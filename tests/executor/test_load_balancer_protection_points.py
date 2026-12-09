"""fuse-protection-points: several points in one balancer (carries lists, per-point state)."""

from datetime import datetime, timedelta

import pytest

from executor.load_balancer import (
    BatteryBalancerInput,
    EVBalancerInput,
    LoadBalancer,
    PointReading,
    ShedLoadInput,
)
from tests.executor.fake_relief import InstantRelief
from tests.executor.lb_config import lb_config, lb_point

T0 = datetime(2026, 1, 1, 12, 0, 0)
V = 230.0


def _balancer(points, **kwargs):
    cfg = lb_config(
        points=points,
        enabled=True,
        nominal_voltage_v=V,
        target_margin_percent=85.0,
        ramp_up_window_s=0,
        sensor_stale_after_s=30,
        **kwargs,
    )
    lb = LoadBalancer(cfg, relief_trigger=InstantRelief(cfg))
    for pt in lb.points:
        pt.trigger = InstantRelief(cfg, rating=pt.cfg.rating_a)
    return lb


def _reading(now, l1, l2=0.0, l3=0.0, age_s=0.0):
    stamp = now - timedelta(seconds=age_s)
    return PointReading({1: l1, 2: l2, 3: l3}, dict.fromkeys((1, 2, 3), stamp))


def _battery(planned_w=10000.0):
    return BatteryBalancerInput(
        planned_w=planned_w,
        applied_cap_w=planned_w,
        reducible_w=planned_w,
        active=True,
        min_w=480.0,
    )


def _grid_house():
    return [
        lb_point(20, point_id="grid", name="Grid", position="grid", not_carried=()),
        lb_point(10, point_id="house", name="House", position="house", not_carried=("battery",)),
    ]


def _tick(lb, readings, entries, now=T0):
    return lb.tick(now, None, None, entries, point_readings=readings)


def test_battery_cut_is_sized_by_the_carrying_point_only():
    lb = _balancer(_grid_house())
    status = _tick(
        lb,
        {"grid": _reading(T0, 24.0, 16.0, 16.0), "house": _reading(T0, 14.0, 5.0, 5.0)},
        [_battery()],
    )
    out = status.battery_output
    assert out is not None
    assert out.state == "throttling"
    # grid overload is 4 A on three phases; the house point's 4 A overload is ignored
    assert out.cap_w == pytest.approx(10000 - 4 * V * 3)


def test_house_overload_does_not_cut_the_battery_but_sheds_a_carried_load():
    lb = _balancer(_grid_house())
    status = _tick(
        lb,
        {"grid": _reading(T0, 8.0, 8.0, 8.0), "house": _reading(T0, 14.0, 4.0, 4.0)},
        [_battery(), ShedLoadInput("tank", "water_heater", [1])],
    )
    assert status.battery_output is not None
    assert status.battery_output.state != "throttling"
    assert status.battery_output.cap_w == pytest.approx(10000)
    assert status.shed_outputs[0].shed is True


def test_load_not_carried_by_the_overloaded_point_is_left_alone():
    points = [
        lb_point(20, point_id="grid", name="Grid", position="grid", not_carried=()),
        lb_point(
            10,
            point_id="house",
            name="House",
            position="house",
            not_carried=("battery", "shed:tank"),
        ),
    ]
    lb = _balancer(points)
    status = _tick(
        lb,
        {"grid": _reading(T0, 8.0, 8.0, 8.0), "house": _reading(T0, 14.0, 4.0, 4.0)},
        [ShedLoadInput("tank", "water_heater", [1])],
    )
    assert status.shed_outputs[0].shed is False


def test_status_lists_every_point_and_the_worst_one():
    lb = _balancer(_grid_house())
    status = _tick(
        lb,
        {"grid": _reading(T0, 10.0, 10.0, 10.0), "house": _reading(T0, 14.0, 4.0, 4.0)},
        [ShedLoadInput("tank", "water_heater", [1])],
    )
    assert [p.id for p in status.points] == ["grid", "house"]
    assert status.worst_point == "house"
    assert [p.worst for p in status.points] == [False, True]
    # top-level phase fields mirror the first point
    assert status.phase_current_a[1] == pytest.approx(10.0)
    assert status.points[0].phase_headroom_a[1] == pytest.approx(10.0)


def test_stale_state_is_per_point():
    lb = _balancer(_grid_house())
    status = _tick(
        lb,
        {"grid": _reading(T0, 5.0, 5.0, 5.0), "house": _reading(T0, 5.0, 5.0, 5.0, age_s=300)},
        [ShedLoadInput("tank", "water_heater", [1])],
    )
    by_id = {p.id: p for p in status.points}
    assert by_id["grid"].stale is False
    assert by_id["house"].stale is True
    assert by_id["house"].stale_phases == [1, 2, 3]


def test_single_point_behaves_like_the_former_single_fuse():
    lb = _balancer([lb_point(20, not_carried=None)])
    status = _tick(lb, {"main": _reading(T0, 24.0, 16.0, 16.0)}, [_battery()])
    assert len(status.points) == 1
    assert status.battery_output is not None
    assert status.battery_output.cap_w == pytest.approx(10000 - 4 * V * 3)


def test_unconfigured_balancer_reports_the_reason():
    cfg = lb_config(enabled=True)
    status = LoadBalancer(cfg).tick(T0, {1: 1.0}, {1: T0}, [])
    assert status.enabled is False


def test_charger_unticked_on_one_point_ignores_that_points_overload():
    points = [
        lb_point(20, point_id="grid", name="Grid", position="grid", not_carried=()),
        lb_point(
            10, point_id="house", name="House", position="house", not_carried=("charger:goe",)
        ),
    ]
    lb = _balancer(points)
    ev = EVBalancerInput(
        charger_id="goe",
        phases=[1, 2, 3],
        current_setpoint_a=16,
        planner_target_a=16,
        min_current_a=6,
        max_current_a=16,
        effective_draw_a=16,
    )
    status = _tick(
        lb,
        {"grid": _reading(T0, 8.0, 8.0, 8.0), "house": _reading(T0, 14.0, 14.0, 14.0)},
        [ev],
    )
    out = status.ev_outputs[0]
    assert out.target_a is None or out.target_a >= 16


def test_charger_carried_by_the_overloaded_point_is_reduced():
    lb = _balancer(_grid_house())
    ev = EVBalancerInput(
        charger_id="goe",
        phases=[1, 2, 3],
        current_setpoint_a=16,
        planner_target_a=16,
        min_current_a=6,
        max_current_a=16,
        effective_draw_a=16,
    )
    status = _tick(
        lb,
        {"grid": _reading(T0, 8.0, 8.0, 8.0), "house": _reading(T0, 14.0, 14.0, 14.0)},
        [ev],
    )
    out = status.ev_outputs[0]
    assert out.target_a is not None and out.target_a < 16


def _ev(setpoint=10, target=16):
    return EVBalancerInput(
        charger_id="goe",
        phases=[1, 2, 3],
        current_setpoint_a=setpoint,
        planner_target_a=target,
        min_current_a=6,
        max_current_a=16,
        effective_draw_a=setpoint,
    )


def test_device_carried_by_no_point_never_gives_way():
    points = [
        lb_point(10, point_id="a", name="A", position="grid", not_carried=("shed:tank",)),
        lb_point(10, point_id="b", name="B", position="house", not_carried=("shed:tank",)),
    ]
    lb = _balancer(points)
    status = _tick(
        lb,
        {"a": _reading(T0, 14.0, 4.0, 4.0), "b": _reading(T0, 14.0, 4.0, 4.0)},
        [ShedLoadInput("tank", "water_heater", [1])],
    )
    assert status.shed_outputs[0].shed is False


def test_cut_is_sized_by_the_worst_carrying_point():
    points = [
        lb_point(20, point_id="a", name="A", position="grid", not_carried=()),
        lb_point(20, point_id="b", name="B", position="house", not_carried=()),
    ]
    lb = _balancer(points)
    status = _tick(
        lb,
        {"a": _reading(T0, 22.0, 10.0, 10.0), "b": _reading(T0, 26.0, 10.0, 10.0)},
        [_battery()],
    )
    out = status.battery_output
    assert out is not None
    assert out.cap_w == pytest.approx(10000 - 6 * V * 3)


def test_increase_waits_until_every_carrying_point_has_room():
    def first_target(house_current):
        points = [
            lb_point(20, point_id="a", name="A", position="grid", not_carried=()),
            lb_point(20, point_id="b", name="B", position="house", not_carried=()),
        ]
        status = _tick(
            _balancer(points),
            {"a": _reading(T0, 12.0, 12.0, 12.0), "b": _reading(T0, house_current, 12.0, 12.0)},
            [_ev()],
        )
        return status.ev_outputs[0].target_a

    assert first_target(12.0) == 11
    # the house point is full (above the 85% target): no ramp-up although the grid point has room
    assert first_target(18.5) == 10


def test_increase_ignores_a_point_that_does_not_carry_the_charger():
    points = [
        lb_point(20, point_id="a", name="A", position="grid", not_carried=()),
        lb_point(20, point_id="b", name="B", position="house", not_carried=("charger:goe",)),
    ]
    status = _tick(
        _balancer(points),
        {"a": _reading(T0, 12.0, 12.0, 12.0), "b": _reading(T0, 19.0, 12.0, 12.0)},
        [_ev()],
    )
    assert status.ev_outputs[0].target_a == 11


class TestReasonsNameThePoint:
    """With several points every phase text says which fuse is meant; one point keeps today's text."""

    def test_stale_reason_names_the_point(self):
        lb = _balancer(_grid_house())
        status = _tick(
            lb,
            {"grid": _reading(T0, 5.0, 5.0, 5.0), "house": _reading(T0, 5.0, 5.0, 5.0, age_s=300)},
            [_ev()],
        )
        reason = status.ev_outputs[0].reason
        assert "Phase sensor(s) stale (House L1 age 300s, House L2 age 300s" in reason
        assert "Grid" not in reason

    def test_urgent_relief_at_the_floor_names_the_point(self):
        lb = _balancer(_grid_house())
        status = _tick(
            lb,
            {"grid": _reading(T0, 8.0, 8.0, 8.0), "house": _reading(T0, 5.0, 30.0, 5.0)},
            [_ev(setpoint=10)],
        )
        reason = status.ev_outputs[0].reason
        assert reason == "Urgent fuse relief on House L2 at the minimum current — pausing"

    def test_hold_for_relief_names_the_overloaded_phase(self):
        lb = _balancer(_grid_house())
        status = _tick(
            lb,
            {"grid": _reading(T0, 8.0, 8.0, 8.0), "house": _reading(T0, 5.0, 12.0, 5.0)},
            [ShedLoadInput("tank", "water_heater", [2]), _ev(setpoint=10)],
        )
        out = status.ev_outputs[0]
        assert "waiting for relief to show on overloaded Grid L2, House L2" in out.reason

    def test_floor_pause_names_the_overloaded_phase(self):
        lb = _balancer(_grid_house())
        ev = EVBalancerInput(
            charger_id="goe",
            phases=[1, 2, 3],
            current_setpoint_a=6,
            planner_target_a=6,
            min_current_a=6,
            max_current_a=16,
            effective_draw_a=6,
        )
        status = _tick(
            lb,
            {"grid": _reading(T0, 8.0, 8.0, 8.0), "house": _reading(T0, 5.0, 11.0, 5.0)},
            [ev],
        )
        assert "Overload on House L2 at the 6A floor" in status.ev_outputs[0].reason

    def test_shed_reason_names_the_point(self):
        lb = _balancer(_grid_house())
        status = _tick(
            lb,
            {"grid": _reading(T0, 8.0, 8.0, 8.0), "house": _reading(T0, 14.0, 4.0, 4.0)},
            [ShedLoadInput("tank", "water_heater", [1])],
        )
        assert "Shed: phase(s) House L1 overloaded" in status.shed_outputs[0].reason

    def test_single_point_keeps_the_plain_wording(self):
        lb = _balancer([lb_point(10, point_id="main", name="Protected fuse")])
        status = _tick(lb, {"main": _reading(T0, 5.0, 30.0, 5.0)}, [_ev(setpoint=10)])
        assert status.ev_outputs[0].reason == "Urgent fuse relief at the minimum current — pausing"
        lb = _balancer([lb_point(10, point_id="main", name="Protected fuse")])
        status = _tick(
            lb,
            {"main": _reading(T0, 12.0, 5.0, 5.0)},
            [ShedLoadInput("tank", "water_heater", [1]), _ev(setpoint=10)],
        )
        reason = status.ev_outputs[0].reason
        assert "waiting for relief to show on overloaded phase(s)" in reason
        assert "Protected fuse" not in reason

    def test_named_phases_helper(self):
        lb = _balancer(_grid_house())
        assert lb._named_phases([1, 2], lambda pt, p: pt.id == "house" and p == 2) == "House L2"
        assert lb._named_phases([1, 2], lambda pt, p: pt.id == "grid") == "Grid L1, Grid L2"
        assert lb._named_phases([1, 3], lambda pt, p: False) == "L1, L3"
        single = _balancer([lb_point(10, point_id="main", name="Protected fuse")])
        assert single._named_phases([2], lambda pt, p: True) == "L2"

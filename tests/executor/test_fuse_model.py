"""Time-current interpolation, heat integration and lifecycle regressions."""

import math
from datetime import datetime, timedelta

import pytest

from executor.config import FuseCustomPoint, LoadBalancingConfig
from executor.fuse_model import (
    DIAZED_GG_POINTS,
    TAU_FLOOR_S,
    TYP_C_POINTS,
    FuseHeatModel,
    Relief,
    fit_cooling_tau_s,
    trip_time_s,
)

T0 = datetime(2026, 1, 1)


def model(**kwargs):
    return FuseHeatModel(LoadBalancingConfig(main_fuse_a=20, **kwargs), 15)


def tick(m, seconds, amps=30, phase=1, stale=False):
    return m.relief_needed(phase, amps, T0 + timedelta(seconds=seconds), stale)


@pytest.mark.parametrize("multiple,seconds", TYP_C_POINTS)
def test_typ_c_anchors(multiple, seconds):
    assert trip_time_s(multiple) == pytest.approx(seconds)


@pytest.mark.parametrize("multiple,seconds", DIAZED_GG_POINTS)
def test_diazed_anchors(multiple, seconds):
    assert trip_time_s(multiple, DIAZED_GG_POINTS, instantaneous=False) == pytest.approx(seconds)


def test_worst_phase_has_independent_heat_and_relief():
    m = model()
    for second in (0, 60, 120, 180, 240):
        cool_relief = tick(m, second, 21, phase=1)
        hot_relief = tick(m, second, 30, phase=3)
    assert cool_relief == Relief()
    assert hot_relief == Relief(13, False)
    assert m.heat(1) == 0
    assert m.heat(3) == pytest.approx(0.8)
    assert m.increase_allowed([1])
    assert not m.increase_allowed([1, 3])


def test_interpolation_and_extensions():
    assert trip_time_s(math.sqrt(1.5 * 2)) == pytest.approx(math.sqrt(300 * 30))
    assert trip_time_s(1.05) == math.inf
    assert trip_time_s(10) == 0.1
    assert trip_time_s(8, DIAZED_GG_POINTS, instantaneous=False) < 10


def test_build_cool_and_repeat():
    m = model()
    tick(m, 0)
    tick(m, 100)
    tick(m, 150)
    assert m.heat(1) == pytest.approx(0.5)
    # 1.05x is above the rating but below the first anchor: no frozen band.
    tick(m, 200, 21)
    assert m.heat(1) == pytest.approx(0.5 * math.exp(-50 * (1 - (1.05 / 1.13) ** 2) / m.tau_s))
    cooled = m.heat(1)
    tick(m, 250, 19)
    assert m.heat(1) < cooled
    tick(m, 350)
    assert m.heat(1) > cooled
    assert tick(m, 400) == Relief(13, False)
    assert m.heat(1) >= 0.8
    assert not m.increase_allowed([1])


def test_below_curve_never_builds():
    m = model()
    for second in range(0, 3601, 100):
        assert tick(m, second, 21) == Relief()
    assert m.heat(1) == 0


def test_urgent_floor_holds_then_cools_slowly():
    m = model()
    relief = tick(m, 0, 60)
    assert relief == Relief(43, True)
    assert m.heat(1) == 0.8
    assert not m.increase_allowed([1])
    tick(m, 1, 17)
    assert m.increase_allowed([1])  # no relief and not heating
    assert m.heat(1) > 0.79  # but the heat itself falls slowly


@pytest.mark.parametrize(
    "preset,points,expected",
    [
        ("typ_c", None, 1653),
        ("diazed_gg", None, 3820),
        ("custom", [FuseCustomPoint(130, 1200), FuseCustomPoint(300, 4)], 1653),
    ],
)
def test_tau_derivation(preset, points, expected):
    kwargs = {"fuse_preset": preset}
    if points:
        kwargs["fuse_custom_points"] = points
    assert model(**kwargs).tau_s == pytest.approx(expected, abs=1)
    assert TAU_FLOOR_S == pytest.approx(1653, abs=1)


def test_slower_custom_curve_exceeds_the_floor():
    m = model(
        fuse_preset="custom",
        fuse_custom_points=[FuseCustomPoint(110, 7200), FuseCustomPoint(300, 3600)],
    )
    fitted = 3600 / math.log(3.0**2 / (3.0**2 - 1.1**2))
    assert fitted > TAU_FLOOR_S
    assert m.tau_s == pytest.approx(max(fit_cooling_tau_s(m.points), fitted))
    assert m.tau_s > TAU_FLOOR_S


def test_cooling_at_no_load_is_exponential():
    m = model()
    m._heat[1] = 0.8
    tick(m, 0, 0)
    for second in range(15, 796, 15):
        tick(m, second, 0)
    assert m.heat(1) == pytest.approx(0.8 * math.exp(-795 / m.tau_s), rel=1e-9)
    assert m.tau_s * math.log(1.6) == pytest.approx(777, abs=2)


def test_cooling_slower_near_rating():
    zero, rated = model(), model()
    for m in (zero, rated):
        m._heat[1] = 0.8
        tick(m, 0, 0)
    tick(zero, 10, 0)
    tick(rated, 10, 20)
    factor_zero = -math.log(zero.heat(1) / 0.8)
    factor_rated = -math.log(rated.heat(1) / 0.8)
    assert factor_rated / factor_zero == pytest.approx(1 - (1 / 1.13) ** 2)


def test_big_overload_then_cut_does_not_cool_in_30_seconds():
    m = model()
    t = 0
    tick(m, t, 35)  # 1.75x
    while m.heat(1) < 0.8:
        t += 5
        tick(m, t, 35)
    start = t
    for t in range(start + 5, start + 35, 5):
        tick(m, t, 17)
    assert m.heat(1) > 0.75


def test_small_overload_cools_at_the_same_rate():
    def drain_seconds(overload_a):
        m = model()
        t = 0
        tick(m, t, overload_a)
        while m.heat(1) < 0.8:
            t += 5
            tick(m, t, overload_a)
        start = t
        while m.heat(1) > 0.5:
            t += 1
            m.relief_needed(1, 0, T0 + timedelta(seconds=t), False)
        return t - start

    assert drain_seconds(24) == pytest.approx(drain_seconds(35), abs=15)
    assert drain_seconds(24) == pytest.approx(777, abs=15)


def test_gap_cools_at_the_rating_and_does_not_integrate_the_reading():
    m = model()
    m._heat[1] = 0.8
    tick(m, 0, 20)
    tick(m, 1800, 30)  # 1.5x reading ends the gap
    expected = 0.8 * math.exp(-1800 * (1 - (1 / 1.13) ** 2) / m.tau_s)
    assert m.heat(1) == pytest.approx(expected)
    assert expected == pytest.approx(0.63, abs=0.01)
    assert m.heat_state(1) == "cooling"
    tick(m, 1850, 30)
    assert m.heat(1) > expected


def test_stale_period_cools_when_fresh_reading_returns():
    m = model()
    m._heat[1] = 0.8
    tick(m, 0, 20)
    assert tick(m, 10, 100, stale=True) == Relief()
    assert not m.increase_allowed([1])
    assert m.heat(1) == 0.8
    tick(m, 610, 17)
    assert m.heat(1) == pytest.approx(0.8 * math.exp(-610 * (1 - (1 / 1.13) ** 2) / m.tau_s))
    assert m.increase_allowed([1])


def test_gap_keeps_safety_floor_when_relief_is_called():
    m = model()
    tick(m, 0, 20)
    assert tick(m, 4000, 60).urgent
    assert m.heat(1) == 0.8


def test_negative_elapsed_time_counts_as_zero():
    m = model()
    m._heat[1] = 0.5
    tick(m, 100, 20)
    tick(m, 50, 17)
    assert m.heat(1) == 0.5


def test_configured_interval_sets_gap_guard_and_urgent():
    m = FuseHeatModel(LoadBalancingConfig(main_fuse_a=20), 300)
    tick(m, 0)
    assert tick(m, 150).urgent
    assert m.heat(1) == 1.3
    tick(m, 450, 17)  # 300 s is inside the guard: integrated at 0.85x
    assert m.heat(1) < 1.3
    m.reset()
    tick(m, 0, 21)
    tick(m, 601, 25)  # beyond the guard: gap cooling, 1.25x reading not integrated
    assert m.heat(1) == 0
    assert m.heat_state(1) == "cold"


def test_custom_curve_and_safety_defaults():
    m = model(
        fuse_preset="custom",
        fuse_custom_points=[FuseCustomPoint(130, 1200), FuseCustomPoint(300, 4)],
    )
    assert trip_time_s(3, m.points, instantaneous=False) == pytest.approx(4)
    assert trip_time_s(6, m.points, instantaneous=False) < 4
    assert model(fuse_preset="diazed_gg").safety_percent == 65
    assert model(fuse_preset="diazed_gg", fuse_safety_percent=70).safety_percent == 70


def test_lifecycle_signature_resets_curve_not_threshold():
    m = model()
    tick(m, 0, 60)
    assert model().heat(1) == 0
    cfg = LoadBalancingConfig(main_fuse_a=20, fuse_safety_percent=90)
    m.configure(cfg, 10)
    assert m.heat(1) == 0.8
    cfg = LoadBalancingConfig(main_fuse_a=16)
    m.configure(cfg, 10)
    assert m.heat(1) == 0
    tick(m, 0, 60)
    m.configure(LoadBalancingConfig(main_fuse_a=16, fuse_preset="custom"), 10)
    assert m.heat(1) == 0
    tick(m, 0, 60)
    m.configure(
        LoadBalancingConfig(
            main_fuse_a=16,
            fuse_preset="custom",
            fuse_custom_points=[FuseCustomPoint(140, 100), FuseCustomPoint(300, 3)],
        ),
        10,
    )
    assert m.heat(1) == 0


def test_heat_state_tracks_actual_changes_and_resets():
    m = model()
    assert m.heat_state(1) == "unavailable"
    tick(m, 0)
    assert m.heat_state(1) == "cold"  # no time integrated yet
    tick(m, 100)
    assert m.heat_state(1) == "heating"
    tick(m, 110, 21)
    assert m.heat_state(1) == "cooling"  # no frozen band between rating and first anchor
    tick(m, 120, 19)
    assert m.heat_state(1) == "cooling"
    tick(m, 230, 0)
    assert m.heat_state(1) == "cooling"
    m._heat[1] = 0.0
    tick(m, 240, 19)
    assert m.heat_state(1) == "cold"
    tick(m, 250, 60)
    assert m.heat_state(1) == "heating"  # urgent floor counts as a model heat increase
    m.configure(LoadBalancingConfig(main_fuse_a=16), 15)
    assert m.heat_state(1) == "unavailable"


def test_holding_only_while_relief_keeps_the_safety_floor():
    m = model()
    tick(m, 0, 60)
    assert m.heat_state(1) == "heating"
    assert tick(m, 0, 60).urgent  # same instant: relief keeps heat at the floor
    assert m.heat_state(1) == "holding"


def test_heat_state_stale_recovery_cools_over_the_gap():
    m = model()
    tick(m, 0)
    tick(m, 100)
    heat = m.heat(1)
    tick(m, 110, 17, stale=True)
    assert m.heat_state(1) == "stale"
    assert m.heat(1) == heat
    tick(m, 120, 17)
    assert m.heat_state(1) == "cooling"
    assert m.heat(1) < heat
    tick(m, 130, float("nan"))
    assert m.heat_state(1) == "unavailable"
    m.reset()
    assert m.heat_state(1) == "unavailable"


def test_heat_state_unconfigured_rating_is_unavailable():
    m = FuseHeatModel(LoadBalancingConfig(main_fuse_a=None), 15)
    tick(m, 0)
    assert m.heat_state(1) == "unavailable"

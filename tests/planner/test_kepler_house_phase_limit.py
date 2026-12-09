"""fuse-protection-points: per-phase house limit from a house protection point."""

from __future__ import annotations

from dataclasses import replace

import pytest

from planner.solver.adapter import resolve_max_house_phase_kw
from tests.planner.test_kepler_ev_phase_limit import LIMIT_KW, _cfg, _ev, _solve


def _config(enabled=True, points=None, voltage=None):
    cfg = {
        "load_balancing": {
            "enabled": enabled,
            "protection_points": points
            if points is not None
            else [{"id": "h", "position": "house", "rating_a": 20}],
        }
    }
    if voltage:
        cfg["system"] = {"grid": {"nominal_voltage_v": voltage}}
    return cfg


class TestResolve:
    def test_house_point_rating_times_voltage(self):
        assert resolve_max_house_phase_kw(_config()) == pytest.approx(LIMIT_KW)

    def test_disabled_balancer_gives_no_limit(self):
        assert resolve_max_house_phase_kw(_config(enabled=False)) is None

    def test_no_house_point_gives_no_limit(self):
        points = [{"id": "g", "position": "grid", "rating_a": 20}]
        assert resolve_max_house_phase_kw(_config(points=points)) is None

    def test_missing_or_invalid_rating_gives_no_limit(self):
        assert resolve_max_house_phase_kw(_config(points=[{"position": "house"}])) is None
        bad = [{"position": "house", "rating_a": "x"}]
        assert resolve_max_house_phase_kw(_config(points=bad)) is None

    def test_no_load_balancing_section(self):
        assert resolve_max_house_phase_kw({}) is None


def test_house_limit_caps_single_phase_charger_on_top_of_house_load():
    # House load 3.6 kW (1.2 kW per phase) leaves 3.4 kW for a charger on one line.
    base = _cfg([_ev("a", (1,))], None)
    free = _solve(base, load_kwh=0.9)
    limited = _solve(replace(base, max_house_phase_kw=LIMIT_KW), load_kwh=0.9)
    assert max(s.ev_charger_results.get("a", 0.0) for s in free.slots[:-4]) > 3.4 + 1e-3
    for s in limited.slots[:-4]:
        assert s.ev_charger_results.get("a", 0.0) <= 3.4 + 1e-4


def test_house_limit_none_leaves_the_plan_unchanged():
    base = _cfg([_ev("a", (1,))], None)
    a = _solve(base, load_kwh=0.9)
    b = _solve(replace(base, max_house_phase_kw=None), load_kwh=0.9)
    assert [round(s.grid_import_kwh, 6) for s in a.slots] == [
        round(s.grid_import_kwh, 6) for s in b.slots
    ]


def test_house_load_alone_above_the_limit_stays_feasible():
    base = replace(_cfg([_ev("a", (1,))], None), max_house_phase_kw=LIMIT_KW)
    res = _solve(base, load_kwh=3.0)
    assert all(s.ev_charger_results.get("a", 0.0) < 1e-6 for s in res.slots[:-4])


def test_battery_grid_charging_is_not_counted_as_house_load():
    from tests.planner.test_kepler_ev_phase_limit import _net_kw

    cfg = replace(_cfg([_ev("a", (1,))], None), max_house_phase_kw=LIMIT_KW)
    res = _solve(cfg, load_kwh=0.9)
    # Battery grid charging may push net import past 3 x the per-phase house limit.
    assert any(_net_kw(s) > 3 * LIMIT_KW + 1e-3 for s in res.slots)
    for s in res.slots[:-4]:
        assert s.ev_charger_results.get("a", 0.0) <= 3.4 + 1e-4

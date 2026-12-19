"""Pipeline wiring of the vacation resolver into per-slot water heater blocking."""

from datetime import datetime
from unittest.mock import MagicMock, patch

import pytest
import pytz

from planner.pipeline import PlannerPipeline
from planner.solver.kepler import KeplerSolver

HEATER = {"id": "main_tank", "enabled": True, "power_kw": 3, "min_kwh_per_day": 3}
TZ = pytz.timezone("Europe/Stockholm")
NOW = TZ.localize(datetime(2026, 10, 19, 15, 0))


async def _plan(tmp_path, monkeypatch, vacation, *, ha_on=False, flag=True, hours=30):
    from tests.fault_injection.test_dst_transitions import make_inputs, planner_config

    monkeypatch.chdir(tmp_path)
    config = planner_config()
    config.update(
        config_version=2,
        water_heating={"defer_up_to_hours": 6, "vacation_mode": vacation},
        water_heaters=[{**HEATER, "sensor": ""}],
        learning={"enable": False, "sqlite_path": str(tmp_path / "x.db")},
    )
    config["system"].update(has_water_heater=flag)
    inputs = make_inputs(NOW.astimezone(pytz.UTC), hours=hours)
    inputs["initial_state"]["vacation_mode"] = ha_on
    captures = []
    original = KeplerSolver.solve

    def capture(self, solver_input, solver_config):
        captures.append((solver_input, solver_config))
        return original(self, solver_input, solver_config)

    with (
        patch("planner.pipeline.load_last_anti_legionella", MagicMock(return_value=None)),
        patch("planner.pipeline.save_last_anti_legionella", MagicMock()),
        patch.object(KeplerSolver, "solve", capture),
    ):
        await PlannerPipeline(config).generate_schedule(
            inputs, mode="baseline", now_override=NOW, save_to_file=False, publish_state=True
        )
    return captures[0]


@pytest.mark.asyncio
async def test_window_ending_inside_horizon_blocks_per_slot_and_sets_ready_by(
    tmp_path, monkeypatch
):
    vacation = {"enabled": True, "start": "2026-10-19T10:00", "end": "2026-10-20T12:00"}
    solver_input, cfg = await _plan(tmp_path, monkeypatch, vacation)
    (heater,) = cfg.water_heaters
    slots = solver_input.slots
    cutoff = TZ.localize(datetime(2026, 10, 20, 0, 0))
    blocked = set(heater.blocked_slots)
    assert blocked == {i for i, s in enumerate(slots) if s.start_time < cutoff}
    ready_starts = [slots[i].start_time for i in heater.ready_slots]
    assert min(ready_starts) == cutoff
    assert max(ready_starts) < TZ.localize(datetime(2026, 10, 20, 12, 0))
    assert heater.ready_kwh == heater.min_kwh_per_day == 3
    assert cfg.water_heating_max_gap_hours == 0.0


@pytest.mark.asyncio
async def test_window_beyond_horizon_with_anti_legionella_due(tmp_path, monkeypatch):
    vacation = {"enabled": True, "start": "", "end": "2026-12-30T12:00"}
    _, cfg = await _plan(tmp_path, monkeypatch, vacation)
    (heater,) = cfg.water_heaters
    assert heater.min_kwh_per_day == 9.0
    assert heater.blocked_slots is None and heater.ready_slots is None


@pytest.mark.asyncio
async def test_ha_toggle_blocks_whole_horizon_without_ready_by(tmp_path, monkeypatch):
    _, cfg = await _plan(tmp_path, monkeypatch, {"enabled": False}, ha_on=True)
    # Whole horizon blocked: only the anti-legionella cycle (due, none recorded) remains.
    (heater,) = cfg.water_heaters
    assert heater.min_kwh_per_day == 9.0
    assert heater.ready_slots is None


@pytest.mark.asyncio
async def test_window_ending_inside_horizon_never_schedules_anti_legionella(tmp_path, monkeypatch):
    vacation = {"enabled": True, "start": "", "end": "2026-10-20T12:00"}
    _, cfg = await _plan(tmp_path, monkeypatch, vacation)
    (heater,) = cfg.water_heaters
    assert heater.min_kwh_per_day == 3


@pytest.mark.asyncio
async def test_ha_off_and_no_window_leaves_heaters_untouched(tmp_path, monkeypatch):
    _, cfg = await _plan(tmp_path, monkeypatch, {"enabled": False}, ha_on=False)
    (heater,) = cfg.water_heaters
    assert heater.blocked_slots is None and heater.ready_slots is None
    assert heater.min_kwh_per_day == 3


@pytest.mark.asyncio
async def test_expired_window_leaves_heaters_untouched(tmp_path, monkeypatch):
    vacation = {"enabled": True, "start": "", "end": "2026-10-01T12:00"}
    _, cfg = await _plan(tmp_path, monkeypatch, vacation)
    (heater,) = cfg.water_heaters
    assert heater.blocked_slots is None


@pytest.mark.asyncio
async def test_flag_off_plans_no_heaters_under_vacation(tmp_path, monkeypatch):
    vacation = {"enabled": True, "start": "", "end": ""}
    _, cfg = await _plan(tmp_path, monkeypatch, vacation, flag=False)
    assert cfg.water_heaters == []

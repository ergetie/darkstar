"""Water heating never runs on battery power (water-heater-battery-isolation)."""

from __future__ import annotations

from datetime import datetime, timedelta

import pulp

from planner.solver.kepler import KeplerSolver
from planner.solver.types import (
    EVChargerInput,
    ExcessPVSinkEntry,
    KeplerBenchmark,
    KeplerConfig,
    KeplerInput,
    KeplerInputSlot,
    KeplerResult,
    WaterHeaterInput,
)

START = datetime(2026, 12, 1, 18, 0)
N_SLOTS = 8
FORCED = [0, 1]


def _slots(pv_kwh: float = 0.0) -> list[KeplerInputSlot]:
    return [
        KeplerInputSlot(
            start_time=START + timedelta(minutes=15 * i),
            end_time=START + timedelta(minutes=15 * (i + 1)),
            load_kwh=1.0,
            pv_kwh=pv_kwh,
            import_price_sek_kwh=5.0 if i < 4 else 1.0,
            export_price_sek_kwh=0.0,
        )
        for i in range(N_SLOTS)
    ]


def _heater(force: list[int] | None = None) -> WaterHeaterInput:
    return WaterHeaterInput(
        id="wh1",
        power_kw=3.0,
        min_kwh_per_day=0.0,
        max_hours_between_heating=0.0,
        min_spacing_hours=0.0,
        force_on_slots=force,
    )


def _config(**kw) -> KeplerConfig:  # type: ignore[no-untyped-def]
    base = {
        "capacity_kwh": 10.0,
        "min_soc_percent": 10.0,
        "max_soc_percent": 100.0,
        "max_charge_power_kw": 5.0,
        "max_discharge_power_kw": 5.0,
        "charge_efficiency": 0.95,
        "discharge_efficiency": 0.95,
        "wear_cost_sek_per_kwh": 0.1,
        "max_import_power_kw": 25.0,
    }
    base.update(kw)
    return KeplerConfig(**base)  # type: ignore[arg-type]


def _solve(cfg: KeplerConfig, soc: float = 10.0, **kw) -> KeplerResult:  # type: ignore[no-untyped-def]
    return KeplerSolver().solve(KeplerInput(slots=_slots(**kw), initial_soc_kwh=soc), cfg)


def test_heating_slot_has_no_discharge_and_idle_slots_still_discharge():
    baseline = _solve(_config())
    assert baseline.slots[0].discharge_kwh > 0.1
    result = _solve(_config(water_heaters=[_heater(FORCED)]))
    for i in FORCED:
        assert result.slots[i].water_heat_kw > 0
        assert result.slots[i].discharge_kwh < 1e-6
    assert any(s.discharge_kwh > 0.1 for s in result.slots[2:4])


def test_boost_slot_has_no_discharge():
    cfg = _config(
        water_heaters=[_heater()],
        excess_pv_slots=[True] * N_SLOTS,
        excess_pv_priority=[
            ExcessPVSinkEntry(type="water_heater_boost", effective_reward_sek_per_kwh=5.0)
        ],
        excess_pv_soc_threshold_percent=0.0,
    )
    result = _solve(cfg, soc=9.9, pv_kwh=5.0)
    boosting = [s for s in result.slots if s.water_heating_boost.get("wh1")]
    assert boosting
    assert all(s.discharge_kwh < 1e-6 for s in boosting)


def test_no_new_binary_variables():
    seen: list[str] = []
    orig = pulp.LpProblem.solve

    def spy(self, *a, **k):  # type: ignore[no-untyped-def]
        seen.extend(v.name for v in self.variables())
        return orig(self, *a, **k)

    pulp.LpProblem.solve = spy  # type: ignore[method-assign]
    try:
        _solve(_config(water_heaters=[_heater(FORCED)]))
    finally:
        pulp.LpProblem.solve = orig  # type: ignore[method-assign]
    assert seen
    assert not any("any_water" in n for n in seen)


def test_water_with_assumed_plugged_ev_shares_grid_and_pv_limit():
    charger = EVChargerInput(
        id="ev1",
        max_power_kw=11.0,
        battery_capacity_kwh=60.0,
        current_soc_percent=50.0,
        plugged_in=False,
        assumed_plugged=True,
        deadline=START + timedelta(minutes=15 * 4),
        required_kwh=5.0,
        control_type="current",
        min_power_kw=4.2,
    )
    result = _solve(_config(water_heaters=[_heater(FORCED)], ev_chargers=[charger]))
    assert result.is_optimal
    for s in result.slots:
        water_kwh = s.water_heat_kw * 0.25
        ev_kwh = s.ev_charger_results.get("ev1", 0.0) * 0.25
        assert water_kwh + ev_kwh <= s.grid_import_kwh + 1e-4  # pv_kwh is 0
        if water_kwh > 0:
            assert s.discharge_kwh < 1e-6


def test_benchmark_mode_unaffected_by_water_block():
    # Task 1.3: benchmark mode drops all devices (recorded heating is in the load),
    # so the new water constraints never apply there and the solve stays feasible.
    bench = KeplerBenchmark(terminal_soc_kwh=5.0, no_discharge_slots=[False] * N_SLOTS)

    def run(cfg: KeplerConfig) -> KeplerResult:
        return KeplerSolver().solve(
            KeplerInput(slots=_slots(), initial_soc_kwh=5.0, benchmark=bench), cfg
        )

    with_water = run(_config(water_heaters=[_heater(FORCED)]))
    without = run(_config())
    assert with_water.is_optimal
    assert [round(s.discharge_kwh, 6) for s in with_water.slots] == [
        round(s.discharge_kwh, 6) for s in without.slots
    ]

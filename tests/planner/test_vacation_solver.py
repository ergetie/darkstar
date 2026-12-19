"""Kepler water heating with blocked slots and a soft ready-by (vacation)."""

from datetime import datetime, timedelta

from planner.solver.kepler import KeplerSolver
from planner.solver.types import (
    KeplerConfig,
    KeplerInput,
    KeplerInputSlot,
    WaterHeaterInput,
)

SLOTS = 96  # two local days of 30-minute slots from 2026-01-15 00:00


def _slots(price=1.0):
    base = datetime(2026, 1, 15, 0, 0)
    return [
        KeplerInputSlot(
            start_time=base + timedelta(minutes=30 * i),
            end_time=base + timedelta(minutes=30 * (i + 1)),
            load_kwh=0.2,
            pv_kwh=0.0,
            import_price_sek_kwh=price,
            export_price_sek_kwh=0.0,
        )
        for i in range(SLOTS)
    ]


def _heater(**kwargs) -> WaterHeaterInput:
    return WaterHeaterInput(
        id="wh",
        power_kw=3.0,
        min_kwh_per_day=6.0,
        max_hours_between_heating=0.0,
        min_spacing_hours=0.0,
        **kwargs,
    )


def _solve(heater, slots=None):
    config = KeplerConfig(
        capacity_kwh=10.0,
        min_soc_percent=10.0,
        max_soc_percent=100.0,
        max_charge_power_kw=5.0,
        max_discharge_power_kw=5.0,
        charge_efficiency=1.0,
        discharge_efficiency=1.0,
        wear_cost_sek_per_kwh=0.0,
        water_heaters=[heater],
        water_reliability_penalty_sek=100.0,
        defer_up_to_hours=0.0,
    )
    result = KeplerSolver().solve(KeplerInput(slots=slots or _slots(), initial_soc_kwh=5.0), config)
    assert result.is_optimal
    return [s.water_heat_kw for s in result.slots]


def test_blocked_range_has_no_heating_and_blocked_day_has_no_minimum():
    heat = _solve(_heater(blocked_slots=list(range(0, 40))))
    assert sum(heat[:40]) == 0
    # Day 1 contains blocked slots: no forced minimum, so nothing is heated in it.
    assert sum(heat[:48]) == 0
    # Day 2 has no blocked slot: the daily minimum applies.
    assert sum(h * 0.5 for h in heat[48:]) >= 6.0 - 0.01


def test_departure_day_is_not_forced_before_leaving():
    # Blocked from slot 30 (15:00) on: the hours before leaving are not forced.
    heat = _solve(_heater(blocked_slots=list(range(30, SLOTS))))
    assert sum(heat) == 0


def test_mid_block_lock_on_blocked_slot_stays_feasible():
    heat = _solve(_heater(blocked_slots=list(range(0, 10)), force_on_slots=[3, 20]))
    assert heat[3] == 0
    assert heat[20] > 0


def test_ready_by_heats_minimum_only_inside_ready_slots():
    heater = _heater(
        blocked_slots=list(range(0, 36)),
        ready_slots=list(range(36, 48)),
        ready_kwh=6.0,
    )
    heat = _solve(heater)
    assert sum(heat[:36]) == 0
    assert sum(h * 0.5 for h in heat[36:48]) >= 6.0 - 0.01


def test_ready_by_starting_at_now_when_return_is_close():
    heater = _heater(ready_slots=list(range(0, 10)), ready_kwh=6.0)
    heat = _solve(heater)
    assert sum(h * 0.5 for h in heat[:10]) >= 6.0 - 0.01


def test_no_ready_slots_means_no_ready_constraint():
    heat = _solve(_heater(blocked_slots=list(range(0, 48))))
    assert sum(heat[:48]) == 0


def test_ready_by_is_soft_when_blocked_slots_cover_it():
    # Infeasible preheat (ready slots are blocked) degrades instead of failing.
    heater = _heater(
        blocked_slots=list(range(0, 48)), ready_slots=list(range(36, 48)), ready_kwh=6.0
    )
    heat = _solve(heater)
    assert sum(heat[:48]) == 0

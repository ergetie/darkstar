"""
Tests for the in-progress slot's daily-minimum credit (fix-water-heating-partial-slot-sawtooth).

Slot 0 is planned over its remaining time only, so it must credit only that time
toward the per-device daily minimum. A full-slot credit lets the solver buy
phantom minimum progress with a few minutes of heating at a peak price.

The horizon stops at the first quota bucket boundary (04:00 with a 4 h deferral)
to keep every solve fast.
"""

from datetime import datetime, timedelta

import pulp
import pytz

from planner.solver.kepler import KeplerSolver
from planner.solver.types import (
    KeplerConfig,
    KeplerInput,
    KeplerInputSlot,
    KeplerResult,
    WaterHeaterInput,
)

TZ = pytz.timezone("Europe/Stockholm")
POWER_KW = 3.0
MIN_KWH = 8.0
PEAK_PRICE = 5.0
NIGHT_PRICE = 2.5
LATE_PRICE = 3.5
SLOT_H = 0.25


def _price(hour: float) -> float:
    if hour >= 22.5 or hour < 1.25:
        return NIGHT_PRICE
    if hour < 6:
        return LATE_PRICE
    return PEAK_PRICE


def _slot(start: datetime, minutes: int, price: float) -> KeplerInputSlot:
    return KeplerInputSlot(
        start_time=start,
        end_time=start + timedelta(minutes=minutes),
        load_kwh=0.3,
        pv_kwh=0.0,
        import_price_sek_kwh=price,
        export_price_sek_kwh=0.5,
    )


def _evening_slots() -> list[KeplerInputSlot]:
    """17:15 -> 04:00 next day in 15-minute slots (one quota bucket)."""
    start = TZ.localize(datetime(2026, 12, 7, 17, 15))
    slots: list[KeplerInputSlot] = []
    for i in range(43):
        s = start + timedelta(minutes=15 * i)
        slots.append(_slot(s, 15, _price(s.hour + s.minute / 60)))
    return slots


def _config(heater: WaterHeaterInput) -> KeplerConfig:
    # Comfort-3 penalties; block cap 2.13 h (8 slots).
    return KeplerConfig(
        capacity_kwh=0.0,
        min_soc_percent=0,
        max_soc_percent=100,
        max_charge_power_kw=5.0,
        max_discharge_power_kw=5.0,
        charge_efficiency=1.0,
        discharge_efficiency=1.0,
        wear_cost_sek_per_kwh=0.0,
        water_heaters=[heater],
        water_reliability_penalty_sek=15.0,
        water_block_start_penalty_sek=3.0,
        water_block_penalty_sek=2.0,
        water_gap_penalty_sek=5.0,
        max_block_hours=2.13,
        defer_up_to_hours=4.0,
        timezone_name="Europe/Stockholm",
    )


def _heater(heated_today_kwh: float) -> WaterHeaterInput:
    return WaterHeaterInput(
        id="wh",
        power_kw=POWER_KW,
        min_kwh_per_day=MIN_KWH,
        max_hours_between_heating=0.0,
        min_spacing_hours=4.0,
        heated_today_kwh=heated_today_kwh,
    )


def _solve_evening(heated_today_kwh: float, remaining_h: float | None) -> KeplerResult:
    slots = _evening_slots()
    data = KeplerInput(slots=slots, initial_soc_kwh=0.0, first_slot_remaining_h=remaining_h)
    return KeplerSolver().solve(data, _config(_heater(heated_today_kwh)))


def _heated_prices(result: KeplerResult, slots: list[KeplerInputSlot]) -> list[float]:
    return [
        slots[i].import_price_sek_kwh for i, s in enumerate(result.slots) if s.water_heat_kw > 0
    ]


def _planned_kwh(result: KeplerResult, remaining_h: float | None) -> float:
    total = 0.0
    for i, s in enumerate(result.slots):
        hours = SLOT_H if i > 0 or remaining_h is None else min(SLOT_H, remaining_h)
        total += s.water_heat_kw * hours
    return total


def test_partial_slot_stub_not_bought_with_phantom_credit() -> None:
    """3 minutes left at peak price: no peak-priced heating, minimum covered at night."""
    remaining_h = 3 / 60
    heated_today = 1.28
    result = _solve_evening(heated_today, remaining_h)
    slots = _evening_slots()

    assert result.slots[0].water_heat_kw == 0.0
    assert all(p <= NIGHT_PRICE for p in _heated_prices(result, slots))
    # Planned energy plus heated_today covers the minimum within one slot.
    assert _planned_kwh(result, remaining_h) + heated_today >= MIN_KWH - POWER_KW * SLOT_H


def test_partial_slot_not_heated_without_heated_today() -> None:
    result = _solve_evening(0.0, 3 / 60)
    slots = _evening_slots()

    assert result.slots[0].water_heat_kw == 0.0
    assert all(p < PEAK_PRICE for p in _heated_prices(result, slots))


def test_boundary_plan_unchanged_without_remaining_time() -> None:
    """No remaining time set: slot 0 keeps its full-slot credit and slot length."""
    slots = _evening_slots()
    result = _solve_evening(1.28, None)
    # Slot 0 is a normal full slot; the plan still prefers the cheap night window.
    assert result.slots[0].water_heat_kw == 0.0
    assert all(p <= NIGHT_PRICE for p in _heated_prices(result, slots))
    assert _planned_kwh(result, None) + 1.28 >= MIN_KWH - POWER_KW * SLOT_H


def test_bucket_boundary_inside_remaining_part_credits_only_in_bucket_part() -> None:
    """Slot 0 03:45-04:15 with 24 min left starts at 03:51; the 04:00 bucket boundary
    splits it into 0.15 h (first bucket) and 0.25 h (second bucket)."""
    start = TZ.localize(datetime(2026, 12, 8, 3, 45))
    slots = [_slot(start, 30, 1.0)]
    for i in range(6):
        slots.append(_slot(start + timedelta(minutes=30 + 15 * i), 15, 1.0))
    data = KeplerInput(slots=slots, initial_soc_kwh=0.0, first_slot_remaining_h=0.4)

    captured: list[pulp.LpProblem] = []
    original_solve = pulp.LpProblem.solve

    def capture(self: pulp.LpProblem, *args, **kwargs):  # type: ignore[no-untyped-def]
        captured.append(self)
        return original_solve(self, *args, **kwargs)

    pulp.LpProblem.solve = capture  # type: ignore[method-assign]
    try:
        KeplerSolver().solve(data, _config(_heater(0.0)))
    finally:
        pulp.LpProblem.solve = original_solve  # type: ignore[method-assign]

    problem = captured[0]
    # Daily-minimum rows are the only ones that carry a min-kWh violation variable.
    coefficients = sorted(
        round(constraint[var], 6)
        for constraint in problem.constraints.values()
        if any(v.name.startswith("water_min_kwh_violation") for v in constraint)
        for var in constraint
        if var.name == "water_heat_wh_0"
    )
    assert coefficients == [round(POWER_KW * 0.15, 6), round(POWER_KW * 0.25, 6)]

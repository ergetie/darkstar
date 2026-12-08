# Proposal

## Why

On a temperature-controlled water heater the planner re-plans every ~30 min and keeps placing a stub of heating in the partially elapsed slot 0 at a high price although a cheap night block exists. The executor turns it into a few-minute setpoint pulse (50 -> 66 -> 50 degC) every half hour, `heated_today` barely rises, and the pattern repeats (prod 2026-12-07). Root cause (design.md): the daily-minimum constraint credits slot 0 with a full slot of energy (0.75 kWh) while the solver only plans, and the heater only delivers, the remaining minutes (0.15 kWh).

## What Changes

- The per-bucket daily-minimum constraint counts the in-progress slot 0 for its remaining time (the same duration the solver uses for slot 0 everywhere else), not the full calendar slot.
- Regression tests: partial slot 0 at peak price must not be heated when a cheap window covers the minimum; the bucket credit of slot 0 equals its remaining time.
- Not in this change (kept as separate items, see design.md): a minimum heating run, and a daily-minimum-aware block-cap floor.

## Capabilities

### New Capabilities

### Modified Capabilities
- `per-device-water-scheduling`: new requirement: the in-progress slot credits only its remaining time toward the daily minimum (additive; the existing requirement text is unchanged).

## Impact

- `planner/solver/kepler.py` (water quota bucket segmentation for slot 0, ~line 1055-1073). Tests under `tests/planner/`. No config, schema, API or executor change. Plans in the last minutes of a slot stop gaining phantom daily-minimum credit, so slot-0 stubs disappear and the minimum is planned in cheap slots.

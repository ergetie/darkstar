# Tasks

## 1. Fix slot-0 daily-minimum credit

- [x] 1.1 In `planner/solver/kepler.py` bucket segmentation (~1057-1073), start slot 0 at `end - slot_hours[0]` when `first_slot_remaining_h` is set. Verify: tests in 2.1-2.3 pass.

## 2. Tests

- [x] 2.1 Regression test (new file `tests/planner/test_water_partial_slot_credit.py`): 3 kW, 8 kWh/day, 4 h spacing, comfort-3 penalties (cap 2.13 h), defer 4 h, heated_today 1.28, 3 min left in slot 0, short horizon of 15-min slots from 17:15 to 04:00 (the first quota bucket boundary, 43 slots, keeps each solve fast), 5.0 SEK evening, cheap night 2.5 SEK from 22:30 to 01:15 then 3.5 until 06:00. Assert no slot priced above the cheap night window carries water heating in the first bucket (before 04:00 next day) and that the bucket's planned energy plus heated_today covers the minimum within one slot (the 04:00 end leaves only the first bucket in the horizon). Verify: fails on current code (slot 0 stub at 17:15), passes after 1.1.
- [x] 2.2 Test the same with `heated_today_kwh = 0` and with `first_slot_remaining_h = None` (boundary plan: unchanged behaviour). Verify: no peak-priced heating in the first; second equals previous plan.
- [x] 2.3 Test a bucket boundary inside the remaining part of slot 0 (slot 0 03:45-04:15 with 24 min left, 04:00 boundary) credits only the in-bucket part (0.15 h / 0.25 h per bucket). Verify: constraint-level assertion on the daily-minimum rows passes.
- [x] 2.4 Run `./scripts/lint.sh` and the water test files (`test_kepler_spacing.py`, `test_water_flow_formulation.py`, `test_water_gap_comfort.py`, `test_multi_device_water_solver.py`, `test_pipeline_water_heaters.py`, `test_kepler_partial_slot_flows.py`). Verify: all green.

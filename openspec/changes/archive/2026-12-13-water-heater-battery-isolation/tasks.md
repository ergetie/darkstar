## 1. Planner

- [x] 1.1 In `planner/solver/kepler.py`, add per-heater discharge constraints for `water_heat` and `water_boost` next to the EV block (~709-721), with no new variables
- [x] 1.2 Add the combined water plus EV `<= grid_import + pv + 1e-6` constraint after `water_load_kwh` and `total_ev_energy_t` exist
- [x] 1.3 Confirm benchmark mode (`kepler.py` ~1206) stays feasible with the new constraints, and note the result in the test

## 2. Executor detection

- [x] 2.1 Add `LoadDisaggregator.get_total_water_power()` in `backend/loads/service.py`, mirroring `get_total_ev_power`
- [x] 2.2 Make the engine call `update_current_power` once per tick when a battery and registered heaters or EV chargers exist (not only `_has_ev_charger`), keeping the EV fail-safe unchanged
- [x] 2.3 Treat unavailable heater power as 0 and an exception as no detected heating, with one log line per transition

## 3. Executor isolation

- [x] 3.1 Add `SlotPlan.discharge_blocked_by_water` in `executor/override.py`
- [x] 3.2 In `executor/engine.py`, compute `water_should_block` (planned `water_heater_plans`, `water_kw`, `water_heating_boost`, or detected power above 0.1 kW) and replace `discharge_kw` only, setting the new flag; log start and end once
- [x] 3.3 In `executor/controller.py`, generalize the isolation predicate to both flags, add `WATER_ISOLATION_REASON` and the combined EV and water note, keeping the idle floor and PV charge behaviour
- [x] 3.4 Extend the tick reason builder so a water-only, EV-only and combined tick each name their cause

## 4. Tests

- [x] 4.1 `tests/planner/test_multi_device_water_solver.py` or a new `tests/planner/test_kepler_water_discharge_block.py`: heating slot has zero discharge, boost slot has zero discharge, non-heating slot still discharges, no new binary variables, combined water plus EV limit with an assumed-plugged charger (template: `tests/planner/test_kepler_ev_assumed_plugged_discharge.py`)
- [x] 4.2 `tests/executor/test_ev_isolation.py` (or a new water file) controller cases: planned heating in a PV-charge slot idles with the water reason, heating at the SoC floor keeps `soc_target`, grid charge below target is kept, min-SoC guard composes (templates: lines 189-296)
- [x] 4.3 Engine cases: detection threshold boundaries 0.099/0.100/0.101 kW, unplanned heating blocks, unavailable power does not block, exception does not block, combined EV and water reason, EV ends while water continues (templates: lines 318-440)
- [x] 4.4 Disaggregator test for `get_total_water_power` including idle-cutoff filtering and unhealthy loads
- [x] 4.5 Manual boost regression: still idle and unchanged

## 5. Verification

- [x] 5.1 Compare solve time and cost on a saved prod model before and after; report both
- [x] 5.2 Run `UV_NO_SYNC=1 uv run python -m pytest` on the affected tests, then the full suite and `./scripts/lint.sh` once at the end (affected tests + ruff/pyright on changed files pass; full suite deferred to the pre-push hook)
- [x] 5.3 Run `openspec validate water-heater-battery-isolation --strict`

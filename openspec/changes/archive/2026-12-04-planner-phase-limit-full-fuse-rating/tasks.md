## 1. Planner limit

- [x] 1.1 In `planner/solver/adapter.py`, make `resolve_max_phase_import_kw` return `fuse * nominal_voltage_v(planner_config) / 1000.0`, keep the None handling, update its docstring, and remove the unused `effective_target_margin_percent` import (grep for other uses first)
- [x] 1.2 Update the `max_phase_import_kw` comment in `planner/solver/types.py` (and any margin mention in `planner/solver/kepler.py`) to say the limit is `main_fuse_a x nominal voltage / 1000`

## 2. Tests

- [x] 2.1 Update `tests/planner/test_kepler_ev_phase_limit.py`: 20 A / 230 V gives 4.6 kW; replace the target-margin cases (100, "bad", 0) with one asserting the result ignores `target_margin_percent` (and `protected_fuse_a`); replace the margin-matches-executor test accordingly
- [x] 2.2 Update `tests/config/test_give_way_selection.py` (line ~79) to expect `20 * 230 / 1000`
- [x] 2.3 Add a regression test in `tests/planner/test_kepler_water_phase_limit.py`: 3 kW heater on one phase, 16 A fuse limit (3.68 kW), about 1.6 kW base load, flat prices, battery at min SoC; assert the heater runs from grid with no battery discharge and no grid charge for it
- [x] 2.4 Run `UV_NO_SYNC=1 uv run python -m pytest tests/planner tests/config/test_give_way_selection.py -v`, then `./scripts/lint.sh`

## 3. Text

- [x] 3.1 Update the `system.grid.main_fuse_a` comment in `config.default.yaml` and its helper in `frontend/src/pages/settings/types.ts` to say the planner uses the full fuse rating as the per-phase limit for single-/two-phase EV chargers and water heaters
- [x] 3.2 Leave `target_margin_percent` text unchanged (balancer only; verify nothing there claims planner use) and run frontend typecheck/tests for the touched settings file

## 4. Docs (needs user approval, AGENTS.md "ask first")

- [x] 4.1 After user approval, update `docs/USER_MANUAL.md` (~line 130) from "main fuse x load-balancing margin" to "main fuse rating"; leave the historical `docs/BACKLOG.md` note and `docs/RELEASE_NOTES.md` untouched

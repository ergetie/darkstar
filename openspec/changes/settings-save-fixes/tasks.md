## 1. Backend merge fix

- [ ] 1.1 In `backend/config_migration.py` `merge_arrays`, make a present empty source list replace the target; keep absent key = default
- [ ] 1.2 Ensure the startup critical-value check (`_extract_critical_values`/L1391) does not flag a deliberate empty `solar_arrays` as lost data
- [ ] 1.3 Add assertions to `tests/config/test_water_heater_save_flow.py:64` and regressions for `water_heaters`, `ev_chargers`, `system.solar_arrays` on the save path (empty replaces, missing keeps default)
- [ ] 1.4 Add startup-migration regressions (`migrate_config`) for the same three arrays, plus a non-empty merge regression

## 2. Zero solar arrays are valid

- [ ] 2.1 `backend/core/forecasts.py`: return a zero forecast with no API call and no placeholder array when there is no array with kwp > 0; drop legacy `solar_array` fallback
- [ ] 2.2 Remove error/failure for empty arrays in `backend/health.py`, `backend/core/readiness.py`, `backend/api/routers/config.py` validation; keep a warning for arrays with kwp <= 0
- [ ] 2.3 `planner/pipeline.py`: log info (not warning) and run with zero PV when arrays are empty
- [ ] 2.4 Tests: forecast with `[]` yields zeros without HTTP call, planner run with zero arrays succeeds, health/readiness/validation report no error

## 3. Profile switch frontend fix

- [ ] 3.1 `useSettingsForm.ts`: derive profile name from the form value with fallback to saved config
- [ ] 3.2 Rework the rebuild effect so a profile-driven `fields` change adds new keys without resetting dirty edits
- [ ] 3.3 Tests in `frontend/src/pages/settings/__tests__/useSettingsForm.test.ts` (and `SystemTab.test.tsx` if needed): new-profile-only key included in `buildPatch` and validation; dirty edits survive switch; single save persists both

## 4. Verify

- [ ] 4.1 `UV_NO_SYNC=1 uv run python -m pytest` for touched tests, then `./scripts/lint.sh`
- [ ] 4.2 Frontend tests and lint via pnpm

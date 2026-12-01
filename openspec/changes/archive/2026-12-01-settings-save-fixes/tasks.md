## 1. Backend merge fix

- [x] 1.1 In `backend/config_migration.py` `merge_arrays`, make a present empty source list replace the target; keep absent key = default
- [x] 1.2 Ensure the startup critical-value check (`_extract_critical_values`) does not flag a deliberate empty `solar_arrays` as lost data (verified: no code change needed, covered by regression tests)
- [x] 1.3 Add assertions to `tests/config/test_water_heater_save_flow.py` and regressions for `water_heaters`, `ev_chargers`, `system.solar_arrays` on the save path (empty replaces, missing keeps default)
- [x] 1.4 Add startup-migration regressions (`migrate_config`) for the same three arrays, plus a non-empty merge regression

## 2. Zero solar arrays are valid

- [x] 2.1 `backend/core/forecasts.py`: return a zero forecast with no API call and no placeholder array when there is no array with kwp > 0; drop legacy `solar_array` fallback
- [x] 2.2 Remove error/failure for empty arrays in `backend/health.py`, `backend/core/readiness.py`, `backend/api/routers/config.py` validation; keep a warning for arrays with kwp <= 0
- [x] 2.3 `planner/pipeline.py`: log info (not warning) and run with zero PV when arrays are empty
- [x] 2.4 Tests: forecast with `[]` yields zeros without HTTP call, planner run with zero arrays succeeds, health/readiness/validation report no error
- [x] 2.5 Remove the dead legacy `solar_array` fallback (key is removed at startup by `config_migration.py`, never converted) from `backend/learning/pv_openmeteo_backfill.py`, `backend/learning/pv_cleaning.py` (`total_solar_kwp`), `ml/weather.py`, `ml/api.py`; adjust tests
- [x] 2.6 `backend/core/readiness.py` `pv_arrays`: arrays present but no kwp > 0 is a `warn` (not `fail`); empty is `pass`; test it

## 3. Profile switch frontend fix

- [x] 3.1 `useSettingsForm.ts`: derive profile name from the form value with fallback to saved config
- [x] 3.2 Rework the rebuild effect so a profile-driven `fields` change adds new keys without resetting dirty edits
- [x] 3.3 Tests in `frontend/src/pages/settings/__tests__/useSettingsForm.test.ts` (and `SystemTab.test.tsx` if needed): new-profile-only key included in `buildPatch` and validation; dirty edits survive switch; single save persists both

## 4. Verify

- [x] 4.1 `UV_NO_SYNC=1 uv run python -m pytest` for touched tests, then `./scripts/lint.sh`
- [x] 4.2 Frontend tests and lint via pnpm

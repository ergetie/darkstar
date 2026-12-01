## Why

Two Settings bugs make saves silently not stick. Removing the last water heater, EV charger or solar array saves `[]`, but the template merge restores the shipped default rows. Switching inverter profile and filling the new profile's entities saves only part of the form, so the user has to save twice.

## What Changes

- An explicit empty list for `water_heaters`, `ev_chargers` or `solar_arrays` replaces the template default in the template merge. A missing key still keeps the default. This covers both the Settings save path and startup migration.
- An empty `solar_arrays` is a valid configuration (PV is optional). Forecast, planner, health, readiness and config validation handle zero arrays without errors, phantom PV or false failures.
- The settings form derives profile-specific entity fields from the profile selected in the form (falling back to the saved config), so they are validated and saved in the same patch, without discarding dirty edits.
- Regression tests for all three arrays (save and startup paths), the zero-array forecast/checks, and the profile switch.

## Capabilities

### New Capabilities

### Modified Capabilities
- `config-migration`: explicit empty equipment arrays survive template merge (save and startup).
- `open-meteo-pv-forecast`: zero configured PV arrays yield a zero forecast without phantom default array or API call.
- `settings-ux`: profile switch saves the new profile's entity fields in one save.

## Impact

- `backend/config_migration.py` (`template_aware_merge`/`merge_arrays`), `backend/api/routers/config.py` (save path, solar validation in `_validate_config_for_save`).
- `backend/core/forecasts.py` (`_get_forecast_data_async`), `backend/health.py` (`_validate_config_structure`), `backend/core/readiness.py` (`check_readiness`), `planner/pipeline.py` (config warnings).
- `frontend/src/pages/settings/hooks/useSettingsForm.ts`, `SystemTab.tsx`.
- Tests: `tests/config/test_water_heater_save_flow.py`, config migration tests, forecast tests, `frontend/src/pages/settings/__tests__/useSettingsForm.test.ts`.
- No schema, dependency or API changes. No docs changes.

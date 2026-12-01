## Context

Verified against current code (see proposal for motivation):

- `backend/config_migration.py` `template_aware_merge` > `merge_arrays` returned early on an empty `source_arr`, keeping defaults. `ARRAY_UNIQUE_KEYS` covers `solar_arrays`, `water_heaters`, `ev_chargers`. Callers: the save path in `backend/api/routers/config.py` and startup `migrate_config`. `_extract_critical_values` records `solar_arrays_count`; only an increase is tolerated, so a legit empty list could look like a decrease.
- `tests/config/test_water_heater_save_flow.py` saved `water_heaters: []` with no assertion.
- Zero-array handling before this change: `_get_forecast_data_async` in `backend/core/forecasts.py` fell back to legacy `solar_array` with default 5 kWp, and used a default 5 kWp array when no array had kwp > 0 (phantom PV). The planner config check in `planner/pipeline.py` only warned; `HealthChecker._validate_config_structure` (`backend/health.py`), `check_readiness` (`backend/core/readiness.py`, fail) and `_validate_config_for_save` (`backend/api/routers/config.py`, warning) all flagged empty arrays. The planner already zeroes PV when `has_solar` is false.
- Frontend: `useSettingsForm.ts` read `config.system?.inverter_profile` (saved) for the profile name, while `SystemTab.tsx` used `form['system.inverter_profile']`. `buildPatch` and validation iterate `fields`. The effect that rebuilds the form from config ran whenever `fields` changed.

## Goals / Non-Goals

**Goals:**
- Empty list replaces defaults; missing key keeps them; both paths.
- Zero solar arrays behaves as zero PV everywhere, with no errors.
- Profile switch saves in one go and keeps dirty edits.

**Non-Goals:**
- No config schema change, no new dependency, no docs edits, no change to non-empty merge semantics.

## Decisions

1. **Merge rule**: in `merge_arrays`, distinguish `key present` from `absent`. The caller `recursive_merge` only reaches `merge_arrays` when the user key exists, so a present empty list sets `target[key] = []`; the early return is removed. Absent keys are untouched (default stays). Alternative (sentinel in the save path only) rejected: startup migration shares the bug.
2. **Startup safety**: a user-written `[]` is deliberate, so the critical-value check must not treat a decrease of `solar_arrays_count` to 0 as lost data when the user config itself had 0. Verified during implementation: no code change was needed (task 1.2). The check compares the config before and after migration, and with the merge fix both sides hold an empty list; regression tests cover it.
3. **Zero arrays are valid** (user decision). Define "no PV arrays" as no array with kwp > 0. `forecasts.py` returns an all-zero forecast (same shape as normal output, including daily dict and per-array lines empty) before any API call; the legacy `solar_array` fallback is dropped: `solar_array` is in `DEPRECATED_KEYS` and `DEPRECATED_NESTED_KEYS["system"]` and no migration converts it into `solar_arrays` first, so it never reaches runtime. The same dead fallback is removed from `backend/learning/pv_openmeteo_backfill.py`, `backend/learning/pv_cleaning.py` (`total_solar_kwp`), `ml/weather.py` and `ml/api.py` so all code agrees. Health/validation: no error or failure when arrays are empty. Readiness: empty arrays pass with an informational message; arrays that exist but have no positive kWp report `warn` (readiness has a `warn` status that does not block `ready`); non-numeric kWp still fails. the user opts out of PV by emptying arrays or by `has_solar=false`. Planner treats it as zero PV and logs info, not a config warning. Keep warnings for arrays that exist with kwp <= 0 (likely misconfiguration).
4. **Frontend**: compute profile name as `form['system.inverter_profile'] ?? config.system.inverter_profile`. Because `fields` then depends on `form`, the effect that rebuilds form state must not reset dirty edits: split into (a) initial/reload build from config, and (b) on profile-field change, merge-in only keys for newly added fields (initialised from config value or empty) while keeping existing form values. Only the profile key, not the whole form, feeds the `fields` memo, to avoid recomputation on every keystroke.

## Risks / Trade-offs

- Removing the 5 kWp fallback changes behaviour for users with `kwp: 0` arrays: they now get zero PV instead of a phantom forecast. This is more correct but visible; mitigated by keeping a warning for kwp <= 0 arrays.
- Users with no equipment and `has_water_heater`/`has_ev_charger` true: check downstream code handles empty `water_heaters`/`ev_chargers` (existing `[]` save escape route in the test suggests it does); verify by test.
- Form rebuild split is the subtle part of the frontend fix; cover with dirty-edit regression tests.

## Open Questions

- Resolved: `has_solar` stays independent of the arrays; empty arrays imply zero PV.
- Resolved (user 2026-12-01): arrays present but all kwp <= 0 yield zero PV, not the placeholder; the kwp <= 0 warning stays.

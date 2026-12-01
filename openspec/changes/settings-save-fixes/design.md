## Context

Verified against current code (see proposal for motivation):

- `backend/config_migration.py:1265` `merge_arrays` returns early on an empty `source_arr`, keeping defaults. `ARRAY_UNIQUE_KEYS` (L1251-1253) covers `solar_arrays`, `water_heaters`, `ev_chargers`. Callers: save path `backend/api/routers/config.py:336` and startup `config_migration.py:1619`. `_extract_critical_values` (L1360) records `solar_arrays_count`; only an increase is tolerated (L1391), so a legit empty list would be flagged as a decrease.
- `tests/config/test_water_heater_save_flow.py:64` saves `water_heaters: []` with no assertion.
- Zero-array handling today: `backend/core/forecasts.py:534` falls back to legacy `solar_array` with default 5 kWp; L587-595 uses a default 5 kWp array when no array has kwp > 0 (phantom PV). `planner/pipeline.py:1617` only warns; `backend/health.py:786-788`, `backend/core/readiness.py:241-252` (fail) and `config.py:1661` (warning) all flag empty arrays. `planner/pipeline.py:1734` already zeroes PV when `has_solar` is false.
- Frontend: `useSettingsForm.ts:91` reads `config.system?.inverter_profile` (saved), while `SystemTab.tsx:51,56` use `form['system.inverter_profile']`. `buildPatch` and validation iterate `fields` (L137, L389-414, L442). The effect at L194-203 rebuilds the whole form from config whenever `fields` changes.

## Goals / Non-Goals

**Goals:**
- Empty list replaces defaults; missing key keeps them; both paths.
- Zero solar arrays behaves as zero PV everywhere, with no errors.
- Profile switch saves in one go and keeps dirty edits.

**Non-Goals:**
- No config schema change, no new dependency, no docs edits, no change to non-empty merge semantics.

## Decisions

1. **Merge rule**: in `merge_arrays`, distinguish `key present` from `absent`. The caller `recursive_merge` only reaches `merge_arrays` when the user key exists, so a present empty list sets `target[key] = []`; the early return is removed. Absent keys are untouched (default stays). Alternative (sentinel in the save path only) rejected: startup migration shares the bug.
2. **Startup safety**: a user-written `[]` is deliberate, so the critical-value check must not treat a decrease of `solar_arrays_count` to 0 as lost data when the user config itself had 0. Compare against the user-config value (before) rather than template-derived value; verify during implementation and add a test.
3. **Zero arrays are valid** (user decision). Define "no PV arrays" as no array with kwp > 0. `forecasts.py` returns an all-zero forecast (same shape as normal output, including daily dict and per-array lines empty) before any API call; the legacy `solar_array` fallback is dropped since that key is deprecated (`config_migration.py:87`). Health/readiness/validation: no error or failure when arrays are empty; the user opts out of PV by emptying arrays or by `has_solar=false`. Planner treats it as zero PV and logs info, not a config warning. Keep warnings for arrays that exist with kwp <= 0 (likely misconfiguration).
4. **Frontend**: compute profile name as `form['system.inverter_profile'] ?? config.system.inverter_profile`. Because `fields` then depends on `form`, the effect that rebuilds form state must not reset dirty edits: split into (a) initial/reload build from config, and (b) on profile-field change, merge-in only keys for newly added fields (initialised from config value or empty) while keeping existing form values. Only the profile key, not the whole form, feeds the `fields` memo, to avoid recomputation on every keystroke.

## Risks / Trade-offs

- Removing the 5 kWp fallback changes behaviour for users with `kwp: 0` arrays: they now get zero PV instead of a phantom forecast. This is more correct but visible; mitigated by keeping a warning for kwp <= 0 arrays.
- Users with no equipment and `has_water_heater`/`has_ev_charger` true: check downstream code handles empty `water_heaters`/`ev_chargers` (existing `[]` save escape route in the test suggests it does); verify by test.
- Form rebuild split is the subtle part of the frontend fix; cover with dirty-edit regression tests.

## Open Questions

- Resolved: `has_solar` stays independent of the arrays; empty arrays imply zero PV.
- Resolved (user 2026-12-01): arrays present but all kwp <= 0 yield zero PV, not the placeholder; the kwp <= 0 warning stays.

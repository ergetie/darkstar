## 1. Config model and boot migration

- [x] 1.1 Add the protection point dataclass and `protection_points` list to `executor/config.py` (id, name, position, rating_a, three phase sensors, phase_sign, preset, safety, custom points, not_carried); parse, default, cap at 4; grid point rating bound to `system.grid.main_fuse_a`; resolve per-entry carriers (default battery off on `house`); remove the single-fuse fields and the legacy-key reads
- [x] 1.2 `backend/config_migration.py`: `_migrate_protection_points` (first point `main` from `protected_fuse_a`, `input_sensors.grid_current_l1..3`, preset, safety, custom points, sign; position always `unspecified`, `rating_a` = `protected_fuse_a` if set else `system.grid.main_fuse_a`; `not_carried: []`; user-intent trigger; list wins; idempotent; log lines like sibling steps), registered in `_migrate_config` before the template merge
- [x] 1.3 Remove the legacy keys from `config.default.yaml` (so the template merge cannot re-add them), add `protection_points: []` with documentation, add the legacy keys to `DEPRECATED_NESTED_KEYS`; executor reports unconfigured with a reason and one warning when legacy keys are found unmigrated (no fallback)
- [x] 1.4 Validation in `backend/api/routers/config.py` (ratings 1-125, unique ids, max one `grid` and one `house`, three sensors per point, curve ranges per point, enabled requires at least one point, grid point requires `system.grid.main_fuse_a`) with messages naming `load_balancing.protection_points`, the point and the fix; drop the old `protected_fuse_a`/`grid_current_l*`/`phase_sign` checks; unit metadata of the point sensors
- [x] 1.5 Tests: parsing and carriers (defaults, new device, unknown keys), migration (position always `unspecified`, effective rating copied from `protected_fuse_a` or `main_fuse_a`, no intent, list wins, second run, template merge does not re-add keys, comments kept), validation errors, unmigrated legacy keys

## 2. Heat model and persistence per point

- [x] 2.1 Instantiate one `FuseHeatModel` per point from the point's rating, preset, safety and custom points (reset on that point's signature change only)
- [x] 2.2 `executor/fuse_heat_store.py`: version 2 file keyed by point id with per-point signature; restore per point; accept the version 1 file into point `main` when its signature matches; drop removed points on write; keep 30 s rate limit and immediate write on relief transition on any point
- [x] 2.3 Tests: round trip with two points, one point changed, old file upgrade, corrupt/missing, write failure, rate limit, removed point

## 3. Balancer across points

- [x] 3.1 Per-point state bundle in `executor/load_balancer.py` (samples, fresh tracking, relief, pool, awaiting bookkeeping, heat model, rating); `tick()` takes readings and timestamps per point; keep a single-point path so existing tests pass against the migrated point
- [x] 3.2 Relief reach from the carries list: per entry the carrying points; needs-relief, cut size (max over carrying points and phases), pool credit and "exhausted" logic restricted to those points; skip entries that do not carry the overloaded point without blocking those below
- [x] 3.3 Increases: room gate, ledger (point dimension), `increase_allowed` and whole-phase restore across all points that carry the device; apply to EV ramp, battery raise and step-up, shed restore, return to 3-phase, resume and re-fit
- [x] 3.4 Stale fail-safe per point (devices carried by a stale point); `own_draw` and averaging per point, battery draw only on points that carry it
- [x] 3.5 Status: per-point list with worst point and carried devices, top-level fields mirroring the first point, point names in reasons and decision logs, per-point trace snapshots
- [x] 3.6 Tests: user scenarios (battery 10 A + grid 10 A causes no cut; battery grid charge cut only for a point that carries it; house overload sheds EV/heater and not battery when unticked; charger unticked on one point), worst point sizing, urgent per point, increases fit all carrying points, ledger on each carrying point, stale per point, device carried by no point, single-point regression

## 4. Engine integration

- [x] 4.1 `executor/engine.py`: read each distinct phase entity once per tick, apply each point's `phase_sign`, convert power to current, supply per-point readings and timestamps to the balancer
- [x] 4.2 Status payload `points[]` plus backward compatible top-level fields; diagnostics bundle includes per-point trace
- [x] 4.3 Wire the point-aware heat store and the history recorder; tests for payload shape and wiring

## 5. Heat and phase history

- [x] 5.1 `ProtectionPointSample` model in `backend/learning/models.py` and an idempotent alembic revision after `d4b8f2a6c1e9` creating `protection_point_samples` (columns per design decision 15, primary key (`point_id`, `sampled_at`), index on `sampled_at`), with downgrade; migration test
- [x] 5.2 `backend/db_safety.py`: retention rule `protection_history` (`executor.protection_history_retention_days`, default 14, minimum 1), `RetentionConfig.protection_history_days`, `_PRUNE_TARGETS` entry (UTC cutoff); `config.default.yaml` key and `frontend/src/config-help.json` entry; prune test
- [x] 5.3 `executor/protection_history.py`: per-tick minute accumulator (mean, peak, last heat, relief, stale), flush of finished minutes through the engine's history session, only while enabled, failures logged once; wire into the engine tick; tests (mean/peak, null minute, slow tick, disabled, failure)
- [x] 5.4 `GET /api/executor/load-balancer/history` in `backend/api/routers/executor.py` (`hours` 1-336, optional `point_id`, bucketing to about 600 buckets, names from config, removed points); tests

## 6. Planner

- [x] 6.1 `planner/solver/adapter.py` and `types.py`: optional `max_house_phase_kw` from the `house` point (rating x nominal voltage) while load balancing is enabled; grid limit and import cap unchanged
- [x] 6.2 `planner/solver/kepler.py`: add the house-load row alongside the existing per-phase row on phase-limited lines (house load = `s.load_kwh` + water + EV + custom + EV surplus, battery charge excluded), same slack and benchmark exemption
- [x] 6.3 Tests: grid limit unchanged, no house point unchanged, house limit on a phase-limited heater, battery charge not counted as house load, house load counted when PV or battery supplies it

## 7. Frontend

- [x] 7.1 `frontend/src/lib/api.ts` and settings types for points, carries, per-point status and the history response
- [x] 7.2 Settings: `ProtectionPointsEditor` in `LoadBalancingTab` replacing the single-fuse fields (one card per point, add/remove up to 4, grid rating read-only with link, three sensors, sign, preset, safety, custom points with `FuseCharacteristicGraph`, carries checklist built from the give-way device list with warning for a device ticked nowhere, phase-label rule help text, position help disclosure); form hook handling for the JSON list and validation; search guides and aliases; follow `docs/design-system/AI_GUIDELINES.md`
- [x] 7.3 Executor page: `FuseHeatStatus`, `LoadBalancerStatusCard` and `useFuseStatus` render and aggregate per point; single point looks as before
- [x] 7.4 Dashboard: `LoadBalancerCompactView` per-point rows (single point unchanged), headline of the worst point, stale only on the stale point
- [x] 7.5 `ProtectionHistoryCard` on the Executor page (point selector, range chips 1 h to 14 d, current chart and heat chart with chart.js, reference lines, hatched relief band `.history-relief-band` in `index.css`, gaps not zeros, tokens via `lib/chartTokens.ts`, 24 h times in configured timezone, redraw on theme change, reduced motion); showcase in `/design-system`
- [x] 7.6 Frontend tests for the editor (defaults, checklist, warning, validation), per-point status on both surfaces, stale and single-point rendering, history card (ranges, empty, gaps)
- [x] 7.7 Document the history chart in `docs/design-system/AI_GUIDELINES.md` (approved by the user; the only `docs/` file to edit)

## 8. Verification

- [x] 8.1 Run `./scripts/lint.sh` and the executor, config, migration, database, planner and frontend test suites
- [x] 8.2 Run `openspec validate fuse-protection-points --strict`

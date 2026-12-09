## Why

The balancer watches one set of phase sensors against one rating. In an install where those sensors are the inverter load (house consumption) sensors, current on the grid side is unwatched, and battery grid charging shows on the grid but not on the load. The reverse also fails: with the battery supplying 10 A and the grid 10 A to the house, the load reading is 20 A against a 16 A rating, so loads are cut although neither the grid connection (10 A) nor the house main fuse (20 A) is overloaded. A single point cannot express an installation that has both a grid subscription and a separate house main fuse behind the grid/inverter junction. There is also no record of how current and heat developed over time, which makes tuning curves and safety percentages guesswork.

## What Changes

- Introduce a list of **protection points** (at most 4). Each point has its own per-phase sensors, sign, rating, fuse curve preset and safety percentage, custom curve points and its own heat model (the existing cooling law and persistence, one instance per point).
- Each point has a **carries list**: which controllable devices pass through it (each EV charger, each water heater, each shed or custom load, and "battery grid charging"). A point is relieved only by cutting devices it carries; nothing is hardcoded. Defaults: everything carried, except battery grid charging on a point whose position is `house`.
- A point has a **position** (`grid`, `house` or `unspecified`; at most one `grid` and one `house`). It only (a) binds the grid point's rating to `system.grid.main_fuse_a`, (b) tells the planner which point is the house point, and (c) sets the default of the battery tick. It does not decide relief.
- The balancer evaluates every point each tick and acts on the worst. Give-way cuts an entry only for overloaded points that carry it and skips it (without blocking entries below) for points it does not pass.
- Every increase (EV ramp, battery raise, shed restore, return to 3-phase, resume, re-fit) must fit every point that carries that device: room gate, pending ledger and increase-allowed gate per point.
- The grid point's rating is `system.grid.main_fuse_a` (single source of truth); a house point has its own rating. The planner keeps its per-phase grid limit from `main_fuse_a` and its total import cap `system.grid.max_power_kw` unchanged, and adds a house per-phase limit only on lines where it already models phase-limited devices.
- **Config migration at boot** (a `_migrate_*` step in `backend/config_migration.py`): the existing single-fuse configuration (`protected_fuse_a`, `input_sensors.grid_current_l1..3`, preset, safety, custom points, `phase_sign`) becomes the first point and the legacy keys are removed. The migrated point is always `main` with position `unspecified` and an explicit `rating_a` (the effective rating: `protected_fuse_a` if set, else `system.grid.main_fuse_a`), because the migration cannot know whether the old sensors measure grid or house current. Existing users see no behaviour change in the balancer or the planner; the user can set the position afterwards.
- Heat persistence file becomes multi-point (keyed per point); an old single-point file restores into the migrated first point when the signature matches.
- **Heat and phase history** (database schema change, approved): new table `protection_point_samples` via an alembic migration, one row per point per minute (per-phase current, peak current and heat, plus rating, safety, relief and stale flags), retained 14 days through the existing retention/prune mechanism, a read API and a history chart on the Executor page (per point, selectable range up to 14 days).
- Rule: L1, L2 and L3 denote the same physical phase on every point. It is a requirement and appears in the settings help text.
- Settings UI: one card per point in the Load Balancing tab. Status: per-point status on the Executor page (`LoadBalancerStatusCard`, `FuseHeatStatus`) and on the Dashboard load balancing card (`LoadBalancerCompactView`).
- Not in scope: EV or house on battery, water heater battery block (separate backlog items), battery-discharge peak shaving. No new dependencies.

## Capabilities

### New Capabilities
- `protection-points`: the protection point concept, configuration, carries list, boot migration, per-point gates, status and persistence.
- `protection-point-history`: the history table, per-minute sampling, retention, read API and Executor-page history chart.

### Modified Capabilities
- `phase-load-balancing`: balancer evaluation, give-way, room gate, ledger and stale fail-safe work across points.
- `fuse-overload-timing`: one heat model, curve, safety and persisted state per point.
- `load-balancing-settings`: point list in configuration, validation, settings cards, Executor page and Dashboard status.
- `grid-power-limits`: planner house limit; grid limit unchanged and bound to `main_fuse_a`.

## Impact

- Executor: `executor/load_balancer.py`, `executor/fuse_model.py`, `executor/fuse_heat_store.py`, `executor/config.py`, `executor/engine.py` (sensor reads, status payload, diagnostics trace, history sampling), new `executor/protection_history.py`.
- Config: `config.default.yaml` (add `protection_points`, `executor.protection_history_retention_days`; remove the migrated legacy keys), `backend/config_migration.py` (new `_migrate_protection_points`, legacy keys added to `DEPRECATED_NESTED_KEYS`), `backend/api/routers/config.py` (validation).
- Database: new alembic revision after `d4b8f2a6c1e9`, model in `backend/learning/models.py`, retention rule and prune target in `backend/db_safety.py`.
- API: `GET /api/executor/load-balancer/history` in `backend/api/routers/executor.py`.
- Planner: `planner/solver/adapter.py`, `planner/solver/types.py`, `planner/solver/kepler.py`.
- Frontend: `frontend/src/pages/settings/` (types, `LoadBalancingTab`, new points editor, form hook, search guides and aliases), `frontend/src/components/FuseHeatStatus.tsx`, `LoadBalancerStatusCard.tsx`, `LoadBalancerCompactView.tsx`, `useFuseStatus.ts`, new history chart card, `frontend/src/pages/Executor.tsx`, `frontend/src/lib/api.ts`, `frontend/src/index.css`, `frontend/src/config-help.json`, `docs/design-system/AI_GUIDELINES.md` (history chart entry, approved by the user; the only `docs/` file touched).
- Runtime file `data/fuse_heat_state.json` changes version (old file still read). Downgrading after the boot migration needs the config backup the migration already takes. Tests across executor, config, migration, database, planner and frontend.

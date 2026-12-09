# Design

## Context

Verified in code today:

- `LoadBalancingConfig` holds one `main_fuse_a` (the effective protected rating: `load_balancing.protected_fuse_a`, else `system.grid.main_fuse_a`), one `fuse_preset`, `fuse_safety_percent`, `fuse_custom_points` and one `phase_sign`. Phase sensors are the global `input_sensors.grid_current_l1/l2/l3`; voltages `input_sensors.grid_voltage_l1/l2/l3`. `config.default.yaml` ships all of those keys, and `template_aware_merge` re-adds any default key a migration removed, so a migration that removes keys must also remove them from the template and list them in `DEPRECATED_NESTED_KEYS`.
- Give-way entries are `(kind, id)` with kind `charger` (a `type: current` EV charger), `shed` (a `loads[]` entry: water heater, binary EV charger or custom entity, keyed by `device_id`) or `battery` (id `battery`). The settings editor (`GiveWayListEditor`, `giveWayOrder.ts`) builds its device list from `ev_chargers[]`, `loads[]` and `batteryGiveWayAvailable(config)`.
- `LoadBalancer` keeps all per-phase state keyed by phase number 1..3: rolling samples and fresh-sample tracking, the trigger's relief per phase (`_relief`), the headroom pool (`_pool`), awaiting-response cuts, and one `FuseHeatModel` (with `increase_allowed`, `relief_needed`, `heat`, `snapshot`, `restore`). The `PendingLedger` is keyed per actuator with amperes per phase. `tick()` takes one `grid_current_a` / `grid_current_updated_at` dict.
- `FuseHeatStore` persists one model to `data/fuse_heat_state.json` (`version` 1, `signature`, `phases`).
- `engine.py` reads the three phase entities once per tick, applies `phase_sign`, converts power to current, and reports one set of phase values in the status payload (`main_fuse_a`, `phase_current_a`, `phase_headroom_a`, `phase_heat_percent`, `phase_heat_state`, `fuse_safety_percent`, `heat_sampled_at`). The engine owns an `ExecutionHistory` (SQLAlchemy sessions on the main SQLite database) used for `execution_log`.
- The planner (`kepler.py`) models the net grid flow (`grid_import - grid_export`, which includes battery grid charging) and house load in its energy balance: `s.load_kwh + water_load_kwh + total_ev_energy_t + custom_entity_load_kwh + ev_surplus_load_kwh` on the load side, battery `charge[t]` listed separately. Its only per-phase constraint applies to phase-limited devices (chargers and water heaters on fewer than 3 lines): base load is spread evenly (net import / 3) and each such device is corrected to its real share, capped at `max_phase_import_kw` = `system.grid.main_fuse_a` x nominal voltage (`resolve_max_phase_import_kw`). There is no per-phase model for 3-phase devices or for the house load. `max_import_power_kw` (from `system.grid.max_power_kw`) is a separate total cap.
- Database conventions: alembic revisions are idempotent (`inspector.get_table_names()` guard, e.g. `a3f5c7e9b1d2`), current head is `d4b8f2a6c1e9`, ORM models live in `backend/learning/models.py`. Retention is table-driven in `backend/db_safety.py`: `_RULES` (config key, default, minimum), `RetentionConfig`, and `_PRUNE_TARGETS` (table, cutoff column, timestamp format, field), executed daily in batches by `DbMaintenanceService`.
- Config migration conventions: `_migrate_*` functions in `backend/config_migration.py` take and return `(config, changed)`, are idempotent, log with the "Migrated"/"Removed deprecated key" lines, run in `_migrate_config` before the template merge, and the legacy key list is also kept in `DEPRECATED_NESTED_KEYS` (final cleanup after the merge). `_migrate_give_way_order` is the closest precedent (builds a new structure from legacy keys, then deletes them).
- Frontend: Executor page already registers chart.js; canvas charts read tokens with `lib/chartTokens.ts` and redraw on the `.dark` class; settings lists are stored in the form as JSON strings and edited by custom editors (`GiveWayListEditor`).
- `fuse-cooling-model` (archived 2026-12-08) added the cooling law, per-curve tau, gap cooling, `increase_allowed`, and persistence. It is reused unchanged per point.

## Goals / Non-Goals

**Goals:** watch grid and house side independently; act only where relief is effective, as declared by the user per point; keep every increase within all points it passes; zero behaviour change for existing single-fuse installs; record heat and phase history for tuning; universal (up to a cap, no installation-specific values).

**Non-Goals:** EV or house on battery, water heater battery block (separate backlog items), battery-discharge peak shaving, changing curves, safety percentages, the cooling law, pacing, or the give-way list semantics, new dependencies, any other schema change than the history table.

## Decisions

1. **Point model.** `load_balancing.protection_points` is a list of at most 4 points:
   - `id`: slug, unique, the stable key for heat persistence and history rows.
   - `name`: display only.
   - `position`: `grid` | `house` | `unspecified` (default `unspecified`). See decision 2.
   - `rating_a`: 1-125, same range as the old `protected_fuse_a`. Not stored for a `grid` point (its rating is `system.grid.main_fuse_a`); required otherwise.
   - `phase_sensors`: `l1`, `l2`, `l3` entity ids, each current or power, auto-detected exactly as today.
   - `phase_sign`: `import_positive` (default) | `import_negative`, per point.
   - `fuse_preset`, `fuse_safety_percent`, `fuse_custom_points`: same rules as today.
   - `not_carried`: optional list of device keys the point does not carry (decision 3).
   `target_margin_percent`, `sensor_stale_after_s`, `nominal_voltage_v`, the voltage sensors and all pacing settings stay global (one margin; shared voltage sensors). At most one `grid` and one `house` point; any number of `unspecified` points within the cap.

2. **Position: kept, narrowly.** The user moved relief reach to the carries list, so position no longer decides relief. It is kept because three things still need a label that the carries list cannot give:
   - `grid`: the point whose rating IS `system.grid.main_fuse_a` (single source of truth, no `min()` of two settings; the settings card shows the value read-only with a link to the System tab). Migration never creates a `grid` point (decision 11); the user sets it afterwards if the sensors measure the grid connection.
   - `house`: the planner's house limit needs to know which point's rating to use (decision 13); the default for the battery tick is off.
   - `unspecified`: a point with its own explicit rating that the planner does not read (e.g. a sub-circuit fuse, or any migrated legacy point, because the migration cannot know what the old sensors measure).
   Position has no effect on the balancer apart from the rating binding and the default of the battery tick when `not_carried` is absent.

3. **Carries list.** Device keys: `charger:<id>`, `shed:<id>` (water heaters, binary EV chargers and custom loads are all `shed` entries keyed by `device_id`) and `battery` (battery grid charging). They match the give-way entries one to one. The settings UI shows a checklist per point built from the same device list as the give-way order editor (the entries selected in `give_way_order`, plus the battery when `batteryGiveWayAvailable`); ticked = carried.
   - Storage is the complement, `not_carried`, so that a device added to the give-way order later is carried by every point by default (protected) and never silently unprotected. The UI is the "carries" view of it.
   - Default when `not_carried` is absent: nothing excluded, except `battery` excluded on a `house` point. The UI writes the list explicitly on save, so the ticks the user sees are what is stored; the executor never infers from position once the list exists.
   - The balancer resolves, per entry, the set of points that carry it: `carriers(entry) = {p : key(entry) not in p.not_carried}`. Everything below (relief, credit, increases, stale) uses only this set. Nothing is hardcoded about EV or water heaters. Unknown keys (device removed) are ignored and dropped on the next save.
   - An entry carried by no point is never cut for, and never held by, any point. The UI shows a warning on the device ("not protected by any point"); it is not an error and saving is not blocked.

4. **Per-point state in the balancer.** All state that is per phase today becomes per point and phase: samples, fresh tracking, relief, pool, awaiting-response bookkeeping, one `FuseHeatModel` and the rating used for headroom. These live in one small per-point bundle; the model class itself is unchanged. L1/L2/L3 denote the same physical phase on every point (a requirement, not detected). `tick()` receives a mapping point id to phase readings and timestamps; the single-point shape stays supported so existing tests keep their meaning.

5. **Relief per entry (effective relief).** An entry needs relief when any point in `carriers(entry)` has a negative pool on one of the entry's phases. Its cut size is the maximum relief over those points and phases (the "largest relief amount" rule already works over phases). When an entry gives way, the relieved amount is folded into the pool of exactly the points in `carriers(entry)`. An entry that does not carry the overloaded point is neither asked to give way nor counted as exhausted: entries below it still see the deficit, so the order is skipped for ineffective entries rather than stalling. Example: with the battery unticked on the house point, a house-point overload sheds EV, heater or custom loads in order and never touches battery grid charging; a grid-point overload may cut any carried entry in `give_way_order`.

6. **Worst point per tick.** Each tick every point evaluates its trigger (heat, relief amount, urgent flag). Relief amounts and urgent flags are never summed across points; an entry reacts to the largest need among its carrying points. The status headline names the point with the highest heat percentage of its safety threshold (or the point calling for relief).

7. **Feedback loop for cuts that do not reach a point.** Cutting an EV or heater reduces house current by its draw; it reduces grid current only when the grid supplies that load. When the battery also supplies the house, a cut may leave a point over its rating. The existing fresh-sample rule, response timeout and repeat cut (further carried entries in order, then pause) converge on this by feedback; no new mechanism is added. Accepted by the user.

8. **Increases fit every carrying point.** The room gate computes room as the minimum over `carriers(device)`: averaged current plus pending ledger plus the step within `target_margin_percent` of that point's rating, and momentary headroom after this tick's cuts. A grant is recorded in the ledger on each carrying point (the ledger gains a point dimension; items still expire on measurement or timeout). `increase_allowed` must hold on every carrying point (relief not called, heat did not rise this tick, readings fresh). Return to 3-phase, resume, re-fit and restore use the same checks. Whole-phase restore (unknown power) measures against each carrying point's full rating.

9. **Stale readings.** A stale or missing reading on a point triggers the existing stale fail-safe (minimum at once, pause after `resume_delay_s`) of every device the point carries; devices it does not carry are unaffected. Heat on the stale point freezes as today. Rationale: a half-blind balancer must not keep ramping a device it can no longer see the effect on. Accepted by the user.

10. **Reading and sign.** The engine reads each distinct entity once per tick (deduplicated across points), applies the point's `phase_sign`, and converts power to current with the shared voltage rule. Readings and timestamps are returned per point.

11. **Configuration and boot migration.** `_migrate_protection_points(config)` in `backend/config_migration.py`, registered in `_migrate_config` before the template merge next to `_migrate_give_way_order`:
    - Trigger: `load_balancing.protection_points` absent or empty AND the legacy configuration shows user intent (any `input_sensors.grid_current_l*` set, `protected_fuse_a` set, `load_balancing.enabled` true, or a preset, safety, custom point or sign that differs from the shipped value). A never-configured install gets no point and an empty list.
    - First point: `id: main`, `name: Protected fuse`, sensors from `input_sensors.grid_current_l1/l2/l3`, `phase_sign`, `fuse_preset`, `fuse_safety_percent`, `fuse_custom_points` copied as they are, `not_carried: []` (everything carried, battery included, which is the legacy behaviour). Position is ALWAYS `unspecified` (never `grid`): the migration cannot know whether the old sensors measure grid or house current, and `unspecified` is the only position that changes nothing for the planner. `rating_a` is the effective rating the balancer used: `protected_fuse_a` if set, else `system.grid.main_fuse_a`. The planner keeps reading `main_fuse_a` for its grid limit, as today, so balancer and planner behave identically for every existing user. Trade-off, accepted by the user: a migrated point no longer follows later changes of `system.grid.main_fuse_a`; setting its position to `grid` restores that binding.
    - Legacy keys then removed: `load_balancing.protected_fuse_a`, `fuse_preset`, `fuse_safety_percent`, `fuse_custom_points`, `phase_sign` and `input_sensors.grid_current_l1..3`. They are removed from `config.default.yaml` (otherwise the template merge re-adds them) and added to `DEPRECATED_NESTED_KEYS` as the safety net, following the existing precedent.
    - Idempotent: with a non-empty `protection_points` the step only drops leftover legacy keys (the list wins); a second run changes nothing. It logs "Migrated ... -> load_balancing.protection_points" and "Removed deprecated key" lines like its siblings, and the migration's timestamped backup covers a downgrade.
    - No load-time synthesis and no first-save materialisation. If the migration failed (config left unmigrated), the executor does not read legacy keys and there is no fallback: load balancing reports unconfigured with a reason naming the legacy keys and one warning is logged.
    - Validation reuses today's messages with the point id in the key path (`load_balancing.protection_points[<id>].rating_a`).

12. **Heat persistence.** `data/fuse_heat_state.json` moves to `version` 2: `{"version": 2, "points": {"<id>": {"signature": ..., "phases": {...}}}}`. `snapshot()`/`restore()` per model are reused; the store loops over points. Signature per point is preset, effective rating and custom points (not sensors). On load: a point is restored only when its own signature matches, otherwise that point starts at 0 with one log line. A `version` 1 file is accepted and restored into the point with id `main` only when its signature matches (this is the migrated point for existing users). Writes stay rate-limited to 30 s, immediate on a relief transition on any point, atomic, failures logged once. Removed points are dropped at the next write; renaming an `id` loses that point's heat (display `name` can be edited freely).

13. **Status payload (backward compatible).** Add `points: [{id, name, position, rating_a, phase_current_a, phase_headroom_a, phase_heat_percent, phase_heat_state, fuse_safety_percent, heat_sampled_at, relief_a (max over phases), carries (device keys), worst}]`. The existing top-level fields mirror the first point so older consumers and tests keep working. Decision reasons name the point when more than one is configured. The diagnostics trace stores raw and averaged currents and sensor ages per point.

14. **Planner.**
    - Grid: unchanged. The per-phase grid limit stays `system.grid.main_fuse_a` x nominal voltage (`resolve_max_phase_import_kw`); the grid point's rating is that same value, so there is nothing to combine. `system.grid.max_power_kw` (the total import cap, `max_import_power_kw`) is untouched.
    - House point: a second per-phase row, built beside the existing one and only on the lines where phase-limited devices already exist: house load per phase = (`s.load_kwh + water_load_kwh + total_ev_energy_t + custom_entity_load_kwh + ev_surplus_load_kwh`, battery `charge[t]` excluded) / 3, plus the same per-device share corrections, at most the `house` point rating x nominal voltage (house load counts whatever supplies it, grid, PV or battery). Same scope gate as today (only slots with phase-limited devices), same slack treatment for forced-on heaters, same benchmark exemption. No new whole-house cap.
    - Nothing is modelled for 3-phase devices or for unbalanced base load; the balancer covers real time.
    - Planner config gains optional `max_house_phase_kw` next to `max_phase_import_kw`; `None` disables it. It is set from the `house` point only while `load_balancing.enabled`.

15. **History table and sampling.** New table `protection_point_samples` (alembic revision on top of `d4b8f2a6c1e9`, idempotent guard, `downgrade` drops it; ORM model `ProtectionPointSample`). One row per point per minute. Primary key `(point_id, sampled_at)`; index on `sampled_at` for pruning.

    | Column | Type | Why |
    |---|---|---|
    | `sampled_at` | String, UTC ISO (minute start, `+00:00`) | the `_UTC` prune format used by `planner_debug`; DST-safe range queries |
    | `point_id` | String | the point's stable id (name can change) |
    | `current_l1_a`, `current_l2_a`, `current_l3_a` | Float, nullable | mean of the fresh readings in the minute; null = no fresh reading, never zero-filled |
    | `peak_l1_a`, `peak_l2_a`, `peak_l3_a` | Float, nullable | maximum of the fresh readings; heat is driven by short peaks the mean hides |
    | `heat_l1_pct`, `heat_l2_pct`, `heat_l3_pct` | Float, nullable | heat percent of trip heat at the last tick of the minute (frozen value while stale) |
    | `rating_a` | Float | rating at sample time so older rows stay interpretable after a change |
    | `safety_percent` | Float | effective safety threshold at sample time, for the chart's threshold line |
    | `relief_active` | Integer 0/1 | the point called for relief at any tick in the minute |
    | `relief_max_a` | Float, nullable | largest relief amount requested in the minute, for sizing |
    | `stale` | Integer 0/1 | any phase stale at any tick, to tell a gap from a quiet minute |

    Sampling: `executor/protection_history.py` accumulates per tick in memory (sum, count, max per phase, last heat, flags) and flushes finished minutes through the engine's `ExecutionHistory` session; with a tick interval above 60 s each tick is its own sample. Only while load balancing is enabled and a point has readings. A write failure is logged once and never affects the tick. Pruning: `_RULES["protection_history"]` = (`executor`, `protection_history_retention_days`, default 14, minimum 1), `RetentionConfig.protection_history_days`, `_PRUNE_TARGETS` entry `("protection_point_samples", "sampled_at", _UTC, "protection_history_days")`, run by the existing daily `DbMaintenanceService`. Size is bounded: 4 points x 1440 rows x 14 days is about 80 000 rows.

16. **History API.** `GET /api/executor/load-balancer/history?hours=24&point_id=` (`hours` 1-336, validated; `point_id` optional). Returns, per point present in the data or the configuration: `id`, `name` (from the current config, the id for removed points), `rating_a`, `safety_percent`, and `samples` bucketed to at most about 600 buckets (bucket minutes = ceil(range / 600)): mean current, max peak, max heat, any relief, any stale, per phase, with null where a bucket has no fresh data. Reads through the engine's history session in a worker thread like the other history endpoints; an empty result is a valid answer.

17. **UI.**
    - Settings (Load Balancing tab): the single protected-fuse/phase-sensor/preset block is replaced by `ProtectionPointsEditor`, one card per point: name, position, rating (a `grid` point shows `main_fuse_a` read-only with a link to System settings), three phase sensors, sign, preset, safety, custom points with the existing `FuseCharacteristicGraph`, and the carries checklist (devices from the give-way list, defaults as in decision 3, warning on a device ticked nowhere). Add/remove up to 4. A help note under the sensors states: L1, L2 and L3 must be the same physical phase on every point. Position help in a collapsed disclosure. Stored in the form as a JSON string like `give_way_order`; search guides and aliases updated.
    - Executor page: `FuseHeatStatus` renders one block per point (name, rating, L1-L3 current and heat bars); `LoadBalancerStatusCard` headline reflects the worst point; new `ProtectionHistoryCard` below it with a point selector (when more than one point), range chips (1 h, 6 h, 24 h, 3 d, 7 d, 14 d) and two chart.js line charts: phase currents (mean lines, peaks optional, dashed rating and target-margin lines) and heat (per phase, dashed safety line). Relief minutes are shaded with a new hatched `.history-relief-band` class (also not colour-only), gaps are real gaps, times are 24 h in the configured timezone, colours come from tokens via `lib/chartTokens.ts`, glows only in dark mode, redraw on the `.dark` class, animations off under `prefers-reduced-motion`.
    - Dashboard: `LoadBalancerCompactView` shows per-point status; a single point looks as before, several points get one condensed row each (name, rating, three phase bars, worst heat percent and state), the card headline reflects the worst point, stale only the stale point. `useFuseStatus` aggregates across points.
    - Design system: new classes in `index.css`, showcase in `/design-system`; the history chart is documented in `docs/design-system/AI_GUIDELINES.md` (approved by the user; the only `docs/` file this change edits).

## Risks / Trade-offs

- Every state map changes shape; this is a wide refactor of a 2100-line module. Mitigation: per-point bundle plus a single-point compatibility path so existing tests run unchanged against the migrated point, then new multi-point tests.
- A wrongly ticked carries list (e.g. battery ticked on a house point whose sensors cannot see grid charging) cuts the battery for nothing, or unticked leaves it unprotected. Mitigation: helper text per device, UI warning for a device carried by no point, defaults that follow position, Executor page lists what each point carries.
- Removing legacy keys is one-way: a downgrade needs the config backup the migration takes. Mitigation: standard timestamped backup, idempotent step, executor warns when legacy keys are found unmigrated.
- A load cut may not relieve the grid point while the battery supplies the house (decision 7); resolved by feedback and escalation, possibly slower than with a single point.
- Two heat models double persisted state and writes; still rate-limited to 30 s total, one file.
- History adds a small write every minute per point; failures are swallowed and logged once, retention keeps the table small.
- The planner house row relies on the existing even-spread assumption; an unbalanced house can still exceed a phase and is left to the balancer.
- A stale point now stops increases and drops the devices it carries to minimum (decision 9).

## Resolved Questions

Decided by the user before implementation:

1. The checklist is stored as the complement `not_carried`; new devices are carried by every point by default.
2. A device ticked on no point shows a UI warning only; saving is not blocked.
3. The planner house limit applies only while `load_balancing.enabled` is true.
4. If the migration failed and legacy keys remain: no fallback; the balancer reports unconfigured with the reason and logs one warning.
5. History retention is the config key `executor.protection_history_retention_days` (default 14, minimum 1). With a tick interval above 60 s, one sample is written per tick.
6. The history chart is added to `docs/design-system/AI_GUIDELINES.md` in this change (the only `docs/` file edited).
7. At most one `grid` and one `house` point.
8. The `peak_l*` history columns are kept.
9. The boot migration always creates point `main` with position `unspecified` and an explicit rating (decision 11).

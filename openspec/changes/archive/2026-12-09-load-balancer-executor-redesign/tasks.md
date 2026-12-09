# Tasks

## 1. Device history backend

- [x] 1.1 Add `LoadBalancerDeviceSample` to `backend/learning/models.py` and alembic revision `f7a9c1d3e5b2` after `e5c7a9b1d3f4` (idempotent upgrade, drop on downgrade); verify with `tests/test_migration_load_balancer_device_samples.py`
- [x] 1.2 `executor/device_history.py`: `DeviceHistoryRecorder` (per minute aggregation per D2, slow tick, disabled, failure logging) and `read_device_history` (bucketing per D2); verify with `tests/executor/test_device_history.py`
- [x] 1.3 Wire the recorder into `executor/engine.py` after the protection recorder and include the interval update; verify with an engine wiring test
- [x] 1.4 Add the table to `_PRUNE_TARGETS` in `backend/db_safety.py`; verify with `tests/backend/test_db_safety_retention.py`
- [x] 1.5 Add `devices` to `GET /api/executor/load-balancer/history`; verify with `tests/backend/test_protection_history_api.py`

## 2. Design tokens and radar

- [x] 2.1 Add `--color-phase-l1/-l2/-l3` (dark and light) to `frontend/src/index.css` and tailwind; verify with a token test and the showcase
- [x] 2.2 Phase-coloured L labels in `FuseRadar` (Executor and Dashboard) and thresholds taken from props only; verify with `FuseRadar` and `LoadBalancerCompactView` tests

## 3. Panel logic and charts

- [x] 3.1 `frontend/src/lib/api.ts`: device history types and `devices` in the history response
- [x] 3.2 `lib/loadBalancerPanel.ts`: reason line, point badges, series and gaps, relief spans, heat cells and trend, tooltip rows, device lanes, rich chips; verify with `lib/loadBalancerPanel.test.ts`
- [x] 3.3 `PointHistoryChart` SVG (zones, bands, relief, NO DATA, heat strip, live values, crosshair, tooltip); verify with component tests
- [x] 3.4 `DeviceLanes` SVG (EV, shed, battery lanes aligned to the charts); verify with component tests
- [x] 3.5 `GiveWayStrip` rich chips with popover on hover, focus and tap; verify with component tests
- [x] 3.6 `LoadBalancerPanel` (header, reason line, rows, selector, lanes, strip, edge states, mobile layout) and `LoadBalancerStatusCard` data flow; remove `FuseHeatStatus` and `ProtectionHistoryCard` from the Executor page; verify with panel and status card tests

## 4. Docs and showcase

- [x] 4.1 `DesignSystem.tsx`: Executor panel states (relieving, stale, four points, disabled) with fixtures
- [x] 4.2 `docs/OPERATIONS.md` (table, retention) and `docs/design-system/AI_GUIDELINES.md` (phase colours, chart, lanes, chips); run prettier on touched files plus `frontend/tailwind.config.cjs` and the guidelines

## 5. Verification

- [x] 5.1 Full `./scripts/lint.sh`, full pytest, full frontend tests all green
- [x] 5.2 Screenshots in `scratch/shots/` (exec-live, exec-live-light, exec-mobile, dashboard-live, showcase-executor, exec-hover) reviewed and layout issues fixed

## 6. Wizard step, readiness and units (added)

- [x] 6.1 Balancer reasons name the point with several points (`executor/load_balancer.py`); update and add tests in `tests/executor/test_load_balancer_protection_points.py`
- [x] 6.2 Protection point phase sensors in the power sensor registry (`power_sensors.py` dotted expander), balancer reading and save validation honour the chosen unit; tests in `tests/core/test_power_sensors.py`, `tests/config/test_config_validation.py`, `tests/executor/test_point_sensor_unit_override.py`
- [x] 6.3 Readiness checks per point sensor (`backend/core/readiness.py`); verify with `tests/backend/test_readiness_protection_points.py`
- [x] 6.4 Wizard: step id `fuse`, data helpers reusing `protectionPoints.ts`, step component matching the mockup, validation, patch paths, review fix link; verify with onboarding vitest files
- [x] 6.5 Entity suggestion rules for point phase sensors, if the suggestion system has per-path rules
- [x] 6.6 Remove orphaned `FuseHeatStatus`, `ProtectionHistoryCard`, unused `protectionHistory.ts` helpers and `.history-relief-band` CSS (grep first)
- [x] 6.7 `docs/USER_MANUAL.md`: wizard step and readiness checks
- [x] 6.8 Full lint, pytest and frontend tests green; screenshots `wiz-fuse-on`, `wiz-fuse-off`, `wiz-fuse-mobile`, `wiz-review-fuse` in `scratch/shots/`

## 7. Give-way order in the wizard and design guide (added)

- [x] 7.1 Pure helper (with `protectionPoints.ts`) that appends missing carried devices to `give_way_order` and `loads` per D15, never removing or reordering; unit tests for append-only, untoggled-everywhere exclusion and existing-order preservation
- [x] 7.2 `FuseStep`: sync the helper result into the wizard config while load balancing is on, add `load_balancing.give_way_order` and `load_balancing.loads` to the step patch, show the one-line order with the Settings pointer; wizard tests (line, patch, review summary)
- [x] 7.3 Backend test that a wizard-shaped config (order, loads, points) passes save validation without errors
- [x] 7.4 `docs/design-system/AI_GUIDELINES.md`: replace the deleted `ProtectionHistoryCard`/`FuseHeatStatus`/`.history-relief-band` text with the Executor Load Balancer panel; grep `docs/` and `frontend/src` for remaining references
- [x] 7.5 Full lint, pytest and frontend tests green; screenshot `scratch/shots/wiz-fuse-giveway.png` reviewed

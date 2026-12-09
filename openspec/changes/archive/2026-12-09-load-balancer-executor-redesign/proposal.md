# Proposal

## Why

The Executor page shows the load balancer as radars with a stats column plus a separate, generic history card. It does not tell the user what the balancer is doing right now and why, the history is split from the live view, the phases have no identity colour, and what the balancer did to each device (EV setpoint, shed loads, battery cap) is not recorded at all, so a cut or a relief period cannot be explained afterwards.

## What Changes

- Replace the Executor page load balancer card and the separate protection history card with one panel: header with state badge and freshness, a plain-language reason line, one row per protection point (radar plus history chart with heat strip, relief and no-data marking, hover crosshair), a device-actions lane section and a rich give-way strip with reasons on hover and tap.
- Add phase identity colours (L1 cyan, L2 violet, L3 pink) as design tokens, used on the radar labels (Executor and Dashboard), chart lines, heat strip labels, end-of-line values and tooltips.
- Draw status as zones (target, rating) on the chart, taking the target margin and the heat action level from the status, never hardcoded.
- Record per-device balancer action history (EV setpoint, planned target, measured draw, phase mode and relief, shed state, battery cap, fail-safe and pause) per minute in a new table `load_balancer_device_samples`, pruned by `executor.protection_history_retention_days`.
- Return the device history from the existing history endpoint in a new `devices` field.
- Range selector is 1 h, 6 h and 24 h and drives every row.
- Update the design system guidelines, the design system showcase (Executor panel states) and the operations docs.
- Add a "Fuse protection" step to the setup wizard (between EV and Review & readiness) that configures load balancing and its protection points with the settings editor's data model, and tell the user the new step in the manual.
- Readiness checks every phase sensor of every protection point (exists, readable unit, fresh), by point name.
- Protection point phase sensors join the power sensor registry, so a unitless sensor can be given W or kW and the balancer and the save validation honour that choice.
- Balancer reasons (urgent relief, hold for relief, 1-phase relief, floor overload, shed) name the point ("Grid L2") when several points exist, so status and notifications say which fuse is meant.
- Remove the orphaned `FuseHeatStatus` and `ProtectionHistoryCard` components, their now-unused helpers and the `.history-relief-band` CSS.

## Capabilities

### New Capabilities
- `load-balancer-executor-panel`: the Executor page load balancer panel (header, reason line, per-point radar and history chart, device lanes, give-way strip, edge states, phase colours).
- `load-balancer-device-history`: per-minute history of balancer actions per device, its table, retention and API field.

### Modified Capabilities
- `phase-load-balancing`: balancer reasons name the point when several points exist.
- `startup-wizard`: the Fuse protection step, the give-way order it fills and the step count.
- `setup-readiness`: protection point sensor checks.
- `sensor-unit-overrides`: protection point phase sensors are power sensors with a unit choice.
- `protection-point-history`: the history API also returns `devices`, retention covers both tables, and the history chart requirement moves into the panel capability (replacing the standalone history card and its 7 d and 14 d ranges in the UI).

## Impact

- Backend: `backend/learning/models.py`, new alembic revision after `e5c7a9b1d3f4`, new `executor/device_history.py`, `executor/engine.py` (recorder wiring), `backend/db_safety.py`, `backend/api/routers/executor.py`.
- Frontend: `lib/api.ts`, `lib/fuseRadar.ts`, new history/lane helpers, `FuseRadar`, `GiveWayStrip`, Executor panel components, `LoadBalancerStatusCard`, removal of `FuseHeatStatus` and `ProtectionHistoryCard` from the Executor page, `DesignSystem.tsx`, `index.css`, `tailwind.config.cjs`.
- Wizard: `components/onboarding/steps.tsx`, `OnboardingWizard.tsx`, `helpers.ts`, `pages/settings/protectionPoints.ts` (shared helpers), readiness: `backend/core/readiness.py`, `backend/core/power_sensors.py`, `backend/api/routers/config.py` (unit-aware save validation), `executor/engine.py` (unit choice), `executor/load_balancer.py` (reasons).
- Docs: `docs/OPERATIONS.md`, `docs/design-system/AI_GUIDELINES.md`, `docs/USER_MANUAL.md` (wizard step and readiness checks, approved).
- Database schema change (approved): one new table. No new dependencies. API change is additive.

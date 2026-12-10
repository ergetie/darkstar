# Tasks

## 1. Live data

- [x] 1.1 Snapshot replay on request (`backend/events.py`) and request on subscribe (`socket.ts`, `hooks.ts`); verify with `tests/backend/test_events_snapshot.py` and `hooks.test.ts`
- [x] 1.2 Shared phase conversion (`executor/phase_readings.py`) and `fuse_phases` push (`backend/ha_socket.py`); verify with `tests/backend/test_ha_socket_fuse_phases.py`
- [x] 1.3 `water_kw` and dual-meter `grid_kw` in the status response, used on first load; verify with `tests/backend/test_system_status_live_fields.py`
- [x] 1.4 Server-clock age, live phase overlay and stale self-heal; verify with `statusAge`, `fuseLivePhases`, `useStaleSelfHeal` and `useFuseStatus` tests
- [x] 1.5 Keep the EV tab's balancer status on unrelated updates and derive the socket path from `<base>`; verify with `CommandDomains.test.tsx` and `socketPath.test.ts`

## 2. LED fuse telemetry

- [x] 2.1 LED telemetry component and helpers, `--color-lb-*` tokens; remove the radar; verify with `fuseTelemetry.test.ts`
- [x] 2.2 Dashboard tab: state chip, points, chips and link, equal tab heights; verify with `LoadBalancerCompactView` and `PowerFlowTabs` tests
- [x] 2.3 Executor panel: LED telemetry beside the history (2/5 to 3/5), over-rating reason; verify with `LoadBalancerPanel` tests

## 3. Power-flow card

- [x] 3.1 Integer layout, chamfers, T junctions, shared activity threshold; verify with `powerFlowGeometry` and `allocatePairs` tests
- [x] 3.2 Grid, chevrons, glow and idle contrast; verify with `PowerFlowGrid.test.tsx` and screenshots at several widths
- [x] 3.3 Larger right-hand values, title-sized status line, full-colour SoC on an idle battery and connected EV; verify with `powerFlowType.test.ts`, `PowerFlowCard.evNode.test.tsx` and screenshots from 320 to 676 px
- [x] 3.4 Dashboard column proportions and design-system showcase

## 4. Docs and verification

- [x] 4.1 Update the design guidelines, user manual and architecture
- [x] 4.2 Full frontend and backend suites, lint, typecheck and `openspec validate --strict`

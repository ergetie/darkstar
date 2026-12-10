# LED fuse telemetry and live data

Written retroactively: the work was designed and reviewed in the preview before this change was recorded.

## Why

After the power-flow and load-balancer redesigns, the fuse radar did not match the power-flow card's industrial telemetry style. Reviewing it also exposed real data faults: both fuse points could show "stale" while Home Assistant was updating, water heating was missing until its sensor next changed, and phase currents only moved once per balancer tick while every other power value was pushed live.

## What Changes

- Replace the tri-phase radar with an LED telemetry view per protection point (20-cell bar per phase, heat track, status badge) on both the Dashboard tab and the Executor page. The Executor keeps its history charts.
- Dashboard tab: only the state chip, the points, the device chips and the Details link; both tabs have the same height and never scroll or resize the card.
- Power-flow card: blueprint grid behind the Flow tab aligned to the bus and node columns, chevrons instead of dots, 45° chamfers and plain T junctions, a crisp line with a soft wide glow, faint node glow, readable unlit LED cells.
- Every node shown as active has a drawn line (shared 0.05 kW threshold).
- Right-hand values (SoC, kWh) are as large as the kW value. The SoC of the battery and of a connected EV stays in full colour while the node is idle.
- Live data: a client that starts listening gets the current state, phase currents are pushed on sensor change, staleness is measured on the server clock, and a stale feed refetches itself.
- `/api/status` includes `water_kw` and the correct grid power for dual-meter setups.
- Fixes: the Energy Resources EV tab lost its balancer status on unrelated updates; the socket path was wrong on deep links without a `<base>` tag (dev server).
- The Dashboard's middle column is wider than the outer two.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `powerflow-card`: grid, chevrons, conduit shape and glow, line threshold, value sizes, idle SoC, complete first load.
- `powerflow-load-balancer-tab`: LED telemetry instead of phase bars, equal tab heights, live phase currents.
- `load-balancer-executor-panel`: LED telemetry instead of the radar, server-clock staleness, badge and chip changes.
- `dashboard-layout`: bento column proportions.
- `dashboard-connection-resilience`: snapshot on subscribe, stale self-heal, socket path.
- `protection-points`: phase currents pushed on sensor change.

## Impact

- Frontend: `PowerFlowCard`, `PowerFlowTabs`, `PowerFlowGrid`, `FuseTelemetry`, `FuseStatusChip`, `LoadBalancerCompactView`, `LoadBalancerPanel`, `LoadBalancerStatusCard`, `CommandDomains`, `Dashboard`, `DesignSystem`, helpers in `frontend/src/lib`, tokens in `index.css`. `FuseRadar` is removed.
- Backend: `backend/events.py`, `backend/ha_socket.py`, `backend/api/routers/system.py`, `executor/phase_readings.py` (shared W to A conversion), `executor/engine.py`, `executor/config.py`.
- API: additive only (`water_kw`, `server_now`, the `request_snapshot` socket event, `fuse_phases` in `live_metrics`). No config, database or dependency change. Balancer decisions are unchanged.
- Docs: design guidelines, user manual and architecture.

# Design

## Context

The Dashboard card and the Executor panel showed protection points as radars, next to a power-flow card built from brackets and LED bars. Live values reach the browser as `live_metrics` deltas that are merged into a server-side cache and replayed on connect.

## Goals / Non-Goals

**Goals:** one visual language for both views, live values that are right without a refresh, honest staleness.

**Non-Goals:** changing balancer decisions or tick rate, changing the history charts, new dependencies.

## Decisions

### 1. One LED component for both pages
`FusePointTelemetry` renders a point on the Dashboard and the Executor; pure logic is in `lib/fuseTelemetry.ts`. Cells 0–13 cover 0–100 % of the rating, cell 14 marks the threshold and 15–19 reach about 142 %, so an overload is visible as distance past a fixed mark. A radar hides small overloads and needs more height.

Being over the rating is amber (OVER RATING). The hazard look is reserved for heat at the point's own action level, because a fuse tolerates a short overload.

### 2. Snapshot on subscribe
The connect snapshot already existed, but a listener mounted later (route change, remount) missed it and then waited for the value to change. `useSocket` now asks for a replay (`request_snapshot`), merged over 50 ms. Polling was rejected: it hides the cause and adds load.

### 3. Push phase currents, keep decisions on the tick
`ha_socket` converts changed phase sensors with the same function as the executor (`executor/phase_readings.py`) and pushes `fuse_phases`. The browser overlays them only when newer than the point's tick sample. Heat and state stay tick-based. A second conversion would drift, so it is shared.

### 4. Staleness on the server clock
Status carries `server_now`. Age is `server_now − heat_sampled_at` plus the local time since arrival, so a wrong browser clock cannot cause or hide "stale". While stale and connected the status is refetched at most every 15 s; offline is never masked. The permanently stale state the user saw once could not be reproduced, so this is a mitigation together with decision 2.

### 5. Whole-pixel layout
Module width and gaps are even integers, which puts every column centre and the bus on whole pixels. The grid pitch is half the column spacing, anchored to the bus and measured from the grid element itself, so grid, marks and idle lines coincide at every width.

### 6. Shared activity threshold
A node lights above 0.05 kW. Splitting loads between sources could drop small shares, which left a lit node without a line. Every active source and load now keeps at least its largest share.

### 7. Glow
A crisp unfiltered core, a tight blurred glow and a wide faint wash, dark mode only. Values are named constants in `PowerFlowCard.tsx`. Chevrons replaced dots after comparing both; `FLOW_MARKER` switches back.

### 8. Value sizes from known glyph widths
The font is monospaced, so text width is computed (`lib/powerFlowType.ts`) rather than measured. The right value matches the left and shrinks only when both do not fit.

## Risks / Trade-offs

- [More socket traffic from phase sensors] → one small payload per sensor change; nothing is sent when balancing is off.
- [A small grid import can be hidden on a bus coloured by a larger source] → accepted; the import node and its stem still show it.

## Migration Plan

None: additive API, no configuration or data change. Roll back by reverting the commit.

## Open Questions

None.

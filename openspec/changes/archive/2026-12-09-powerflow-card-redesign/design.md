# Design

## Context

See `proposal.md` for motivation and scope. The Dashboard places `PowerFlowTabs` in the middle top cell of a 3-column desktop bento grid (`~440–468 px` wide, `~260–290 px` tall) and full-width on mobile (`~358 px` on a 390 px viewport). Previously, `PowerFlowCard` drew a fixed `400×180` SVG, leaving large margins and scaling text uniformly down to small sizes. Existing specs (`powerflow-ev-node`, `powerflow-house-load`, `powerflow-load-balancer-tab`) and unit tests (`PowerFlowCard.computeEnabledNodes.test.ts`, `PowerFlowCard.partitionFlow.test.ts`, `PowerFlowCard.evNode.test.tsx`, `PowerFlowTabs.test.tsx`) constrain exported helpers and EV node behavior.

## Goals / Non-Goals

**Goals:**
- Keep geometry, Kirchhoff bus routing, LED scaling, and status text in a pure, DOM-free module (`frontend/src/lib/powerFlowGeometry.ts`) so all routing and sizing invariants are unit-tested independently of React/jsdom.
- Render SVG conduits and animated dots in exact 1:1 CSS pixels matching the measured container width (`useElementWidth`) so rounded corners, stroke widths, and `offset-path` coordinates never distort.
- Support both Darkstar dark mode (vivid industrial telemetry palette + dark-only glow) and light mode (AA contrast on `#EFEFEF`, zero glow) strictly through CSS custom properties in `frontend/src/index.css`.
- Allow the dark-mode ambient radial glow to span the full outer `<Card>` in `PowerFlowTabs` without breaking `LoadBalancerCompactView` overflow containment.

**Non-Goals:**
- Changing backend live-metrics payloads, WebSocket schemas, `PowerFlowRegistry` contracts, or `PowerFlowHouse` math.
- Modifying `docs/design-system/AI_GUIDELINES.md` in this change (separate docs update once approved).
- Adding new npm dependencies.

## Decisions

### 1. Hybrid HTML modules + 1:1 pixel SVG conduit layer (`useElementWidth`)
- **Choice**: Position HTML `TelemetryModule` cards using exact pixel boxes computed from `useElementWidth`, layered over a matching `<svg width={W} height={H} viewBox="0 0 W H">` for the bus, conduits, and dots.
- **Rationale**: Pure SVG scaling (`viewBox="0 0 640 340"`) shrank small status labels below 7 px at 360–440 px widths, while `preserveAspectRatio="none"` distorted arcs and circles. Measuring exact pixel width with the existing `useElementWidth` hook (the same pattern used in `PointHistoryChart`) provides crisp typography across `wide` (`≥ 600 px`), `bento` (`400–599 px`), and `compact` (`< 400 px`) breakpoints and exact 1:1 coordinates for CSS `offset-path`.
- **Alternatives considered**: Pure SVG with fixed viewBox (poor legibility at compact/bento widths); CSS Grid modules with percentage SVG overlay (aspect distortion on corners and flow dots).

### 2. Kirchhoff net-flow bus conduits + animated solid dots (instead of chevrons or tie lines)
- **Choice**: Compute net directional power per elementary bus interval across sorted unique column X coordinates, draw non-overlapping conduit subpaths grouped by dominant source tone (`solar | battery | grid`), and animate solid conduit-colored `<circle>` orbs along each active rounded `FlowRoute` via CSS `offset-path: path('...')`.
- **Rationale**: Iterative visual review showed SCADA chevrons cluttered the compact bento bus, horizontal inter-module tie lines added visual noise, and white-centered/dark-ringed dots created bullseye hotspots. Solid conduit-colored dots with soft dark-mode glow halos communicate direction and relative power cleanly while keeping the schematic minimal.
- **Alternatives considered**: Stationary animated SCADA chevrons (cluttered at bento width); SMIL `<animateMotion>` (less GPU-composited than CSS `offset-path`); proportional all-to-all bus lines without net cancellation (overlapping opposite flows on shared bus segments).

### 3. `filterUnits="userSpaceOnUse"` SVG glow filters with unique `useId()` IDs
- **Choice**: Use separate `userSpaceOnUse` Gaussian blur filters for conduits (`x={-30} y={-30} width={W+60} height={H+60}`) and flow dots (`x={-24} y={-24} width={48} height={48}` centered at each dot's local `(0, 0)` origin), keyed by `useId()`.
- **Rationale**: SVG's default `filterUnits="objectBoundingBox"` with `30%` padding on a `9 px` circle gives only `~2.9 px` of filter margin, clipping `feGaussianBlur` into a visible square box (and clipping zero-height horizontal or zero-width vertical lines). User-space filter regions guarantee round, unclipped glow halos everywhere and prevent ID collisions when multiple cards render on `/design-system`.

### 4. Card-spanning ambient glow via `PowerFlowTabs` containing block
- **Choice**: Render `.pf-ambient` (`position: absolute; inset: 0`) as a sibling ahead of `PowerFlowCard`'s measured stage, set `relative` on `<Card>` in `PowerFlowTabs`, lift the tab strip with `relative z-10`, and remove `overflow-hidden` from the inner flow wrapper (retaining `min-h-0` and `<Card>`'s outer `overflow-hidden`).
- **Rationale**: Keeping `.pf-ambient` inside `PowerFlowCard`'s fixed-height stage caused a sharp horizontal glow cutoff below the `Flow | Load Balancer` tab strip. Anchoring it to `<Card>` makes the ambient wash fill cleanly to the rounded card border while unmounting automatically when switching to the Load Balancer tab.

### 5. Equipment-rated 16-cell LED bars with truthful status footers
- **Choice**: Battery maps SoC % (`0–100%`) across 16 cells with a fractional boundary cell and crisp vertical marker; solar, grid, house, water, and EV map active `kW` against configured capacities in `systemConfig` (`solar_arrays[].kwp`, `grid.max_power_kw` / `main_fuse_a`, `water_heaters[].power_kw`, `ev_chargers` power) with safe fallbacks (`6`, `8`, `6`, `3`, `11` kW).
- **Rationale**: Matches Darkstar's "never fabricate telemetry" rule—status footers show real states (`ACTIVE // PV_GEN`, `DISCHG • 2.9 kW`, `[ OK ] STANDBY`, `ACTIVE • BASE LOAD`, `HEATING • 2.2 kW`, `STANDBY • CONNECTED`) rather than mock placeholders like `L1 DRAW` or `0% HEAT`.

## Risks / Trade-offs

- [jsdom lacks `ResizeObserver` / layout width] → `computePowerFlowLayout` falls back cleanly to `460 px` (`bento`) when `containerWidth <= 0`, keeping unit tests deterministic.
- [CSS `offset-path: path('...')` with `prefers-reduced-motion: reduce`] → Using `animation-play-state: paused` instead of `animation: none` preserves staggered negative `animation-delay` offsets so static dots remain distributed along active routes rather than stacking at `0%`.
- [Removing `overflow-hidden` from `PowerFlowTabs` inner wrapper] → `<Card>` retains `overflow-hidden` and `LoadBalancerCompactView` retains its own `overflow-hidden` + `min-h-0`, preventing any layout regression on the Load Balancer tab.

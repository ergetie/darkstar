# Proposal

## Why

The dashboard's previous `PowerFlowCard` rendered small SVG bracket nodes inside a fixed `400×180` viewBox, leaving excess empty space in the central bento column and offering limited live telemetry at a glance (no capacity/SoC bar visualization or per-node operational status). Redesigning the card as a responsive industrial telemetry schematic makes live power distribution, battery state of charge, and load utilization immediately readable across desktop, bento, and mobile widths in both dark and light themes.

## What Changes

- Replace the fixed-viewBox pure-SVG bracket nodes in `PowerFlowCard` with a responsive 2×3 telemetry module layout measured via `useElementWidth` (`wide`, `bento`, and `compact` breakpoints) paired with a 1:1 CSS-pixel SVG schematic layer for the central horizontal bus, vertical stems, active glowing conduits, and GPU-composited animated flow dots (`offset-path`).
- Add a pure geometry, routing, LED bar, and module-display helper module (`frontend/src/lib/powerFlowGeometry.ts`) implementing Kirchhoff net-flow bus resolution, non-overlapping rounded conduit path construction, 16-cell discrete LED bars (Battery SoC with fractional cell + threshold marker; power nodes scaled against configured equipment ratings), and truthful status footers.
- Add `--color-pf-*` design tokens to `frontend/src/index.css` for dark mode (industrial telemetry palette) and light mode (AA-contrast variants), keeping glow filters, LED halos, and the card-spanning ambient radial wash strictly dark-mode-only (`.pf-glow`, `.pf-ambient`, `.dark .pf-led-lit`) and respecting `prefers-reduced-motion: reduce`.
- Update `PowerFlowTabs` so the outer `<Card>` acts as the positioned clipping container (`relative ... overflow-hidden`) while the inner flow wrapper avoids clipping, allowing the dark-mode ambient glow to extend smoothly to all four card edges behind the `Flow | Load Balancer` tab strip.
- Preserve all existing `PowerFlowCard` pure helper exports (`cxFor`, `exitYFor`, `toPathD`, `computeEnabledNodes`, `partitionFlow`), EV node state semantics (`powerflow-ev-node`), and interactive EV charger detail popover.
- Replace the static circle SVG in `/design-system` (`DesignSystem.tsx`) with live `<PowerFlowCard />` showcases covering wide and bento widths across four operating scenarios.

## Capabilities

### New Capabilities
- `powerflow-card`: Responsive industrial telemetry layout, 16-cell discrete LED bars, unified central bus with Kirchhoff net-flow conduits and animated flow dots, dark/light design tokens with full-bleed dark-mode ambient glow, and truthful per-module status formatting for the Dashboard PowerFlow card.

### Modified Capabilities
<!-- No existing spec requirements change; powerflow-ev-node, powerflow-house-load, and powerflow-load-balancer-tab behavior remain preserved. -->

## Impact

- Frontend components & styles:
  - `frontend/src/index.css` (new `--color-pf-*` tokens, `.pf-glow`, `.pf-ambient`, `.pf-flow-dot`, `.pf-conduit-pulse`, `.pf-led-breathe`, removal of unused `.flow-dot`)
  - `frontend/src/lib/powerFlowGeometry.ts` (new pure layout, conduit routing, LED scaling, and display formatting module)
  - `frontend/src/components/PowerFlowCard.tsx` (redesigned card using `useElementWidth`, 1:1 pixel SVG conduits/dots, HTML `TelemetryModule` cards, and HTML EV popover)
  - `frontend/src/components/PowerFlowTabs.tsx` (`relative` on `<Card>`, `relative z-10` on tab strip, `min-h-0` without inner `overflow-hidden` for full-bleed ambient glow)
  - `frontend/src/pages/DesignSystem.tsx` (updated **Power Flow Visualization** showcase)
- Tests:
  - `frontend/src/lib/powerFlowGeometry.test.ts` (new unit tests for layout, Kirchhoff routing, LED bars, and display labels)
  - `frontend/src/components/PowerFlowCard.evNode.test.tsx` (updated dimming selector from SVG `g[opacity]` to `data-dimmed`)
- No backend, API, database, or `config.yaml` changes.

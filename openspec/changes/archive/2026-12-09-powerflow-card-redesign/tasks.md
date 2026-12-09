# Tasks

## 1. Design Tokens & Animations

- [x] 1.1 Add `--color-pf-*` light (`:root`) and dark (`.dark`) design tokens, dark-mode-only glow classes (`.pf-glow`, `.pf-ambient`, `.dark .pf-led-lit`, `.dark .pf-led-marker`), and `.pf-flow-dot` / `.pf-conduit-pulse` / `.pf-led-breathe` animations (with `prefers-reduced-motion: reduce` support) to `frontend/src/index.css`; remove unused `.flow-dot` rules. Verify via `pnpm --dir frontend build` and visual inspection in dark and light mode.

## 2. Geometry, Routing & LED Logic

- [x] 2.1 Implement `computePowerFlowLayout`, `computeConduitGraph`, `computeLedBar`, and `deriveModuleDisplay` in `frontend/src/lib/powerFlowGeometry.ts` covering `wide`/`bento`/`compact` breakpoints, Kirchhoff net-flow conduits, rounded `FlowRoute` dot paths, 16-cell LED scaling, and truthful status footers.
- [x] 2.2 Add unit tests in `frontend/src/lib/powerFlowGeometry.test.ts` covering responsive layouts, asymmetric node counts, left/right/vertical flow routes, Kirchhoff cancellation, Battery SoC fractional LEDs, equipment-rated capacity scaling, and module status formatting; verify with `npx vitest run src/lib/powerFlowGeometry.test.ts`.

## 3. PowerFlow Component & Tabs Integration

- [x] 3.1 Redesign `frontend/src/components/PowerFlowCard.tsx` using `useElementWidth`, 1:1 pixel SVG bus/conduit/flow-dot rendering with `filterUnits="userSpaceOnUse"` glow filters (keyed via `useId()`), C-bracketed `TelemetryModule` cards, 16-cell LED bars, EV state icons, keyboard/click EV popover, and preserved pure helper exports; update `frontend/src/components/PowerFlowCard.evNode.test.tsx` (`data-dimmed`) and verify all PowerFlow unit tests pass.
- [x] 3.2 Update `frontend/src/components/PowerFlowTabs.tsx` (`relative` on `<Card>`, `relative z-10` on the tab strip, `min-h-0` without inner `overflow-hidden`) so the dark-mode ambient glow reaches the outer card edges without clipping; verify with `npx vitest run src/components/PowerFlowTabs.test.tsx` and dark-mode screenshot inspection.

## 4. Design System Showcase & Verification

- [x] 4.1 Replace the static Power Flow SVG in `frontend/src/pages/DesignSystem.tsx` with live `<PowerFlowCard />` wide and 2×2 bento scenario showcases.
- [x] 4.2 Verify formatting, lint (`pnpm lint`), TypeScript (`npx tsc --noEmit`), PowerFlow unit tests, production build (`pnpm build`), and Playwright desktop/mobile/showcase screenshots in dark and light mode (`scratch/shots/powerflow-v4-*.png`).

## Workflow follow-up

- Archive the change (`openspec-archive-change`) to sync `specs/powerflow-card/spec.md` into `openspec/specs/powerflow-card/spec.md` once approved.
- Optionally update `docs/design-system/AI_GUIDELINES.md` with the PowerFlow component tokens/rules when approved.

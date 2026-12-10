# Tasks

## 1. Layout and shared pieces

- [x] 1.1 Standard LED grid: `--led-*` tokens and `lib/ledGrid.ts`, kept equal by `ledGrid.test.ts`; `CornerFrame` grid off by default
- [x] 1.2 `useLedAlignedGrid` and `useLedFit` (grid lines through the LED gaps, whole-pixel pitch on narrow rows)
- [x] 1.3 `DashboardBento`: three equal columns placed by available devices; verify with `DashboardBento.test.tsx` and `Dashboard.bento.test.tsx`
- [x] 1.4 Wide-screen zoom (`.app-zoom`, `--ui-zoom`, `--page-max`, `lib/uiZoom.ts`, `lib/chartUiZoom.ts`); verify with `uiZoom.test.ts` and `chartUiZoom.test.ts`
- [x] 1.5 `accent-ink` token, card header language on the Schedule chart card

## 2. Cards

- [x] 2.1 Grid & Financial split out of `CommandDomains` into `components/gridFinancial` and `lib/gridFinancial`; verify with `GridFinancialCard.test.tsx` and `gridFinancial.test.ts`
- [x] 2.2 Cost chart scrubbing and zoom-correct measurement; verify with `CostSeriesChart.test.tsx` and `CostSeriesChart.geometry.test.ts`
- [x] 2.3 Power Flow card with LIVE | VS FCST (`PowerFlowPanel`, `lib/powerFlowForecast`); remove `PowerFlowTabs`; verify with `PowerFlowPanel.test.tsx` and `powerFlowForecast.test.ts`
- [x] 2.4 Load Balancer card, stacked points, one-line phase rows, details drawer with history; verify with `LoadBalancerCard.test.tsx`, `LoadBalancerCompactView.test.tsx`, `LoadHistoryStrip.test.tsx`, `fuseTelemetry.test.ts`
- [x] 2.5 EV card with goal menu and target bar; verify with `EvCard.test.tsx`, `EvTargetBar.test.tsx`, `evGoal.test.ts`, `EVChargingCard.test.tsx`
- [x] 2.6 Battery & Strategy compact legend and reserve line; dot-matrix outlook; verify with `BatteryStrategyCard.render.test.tsx` and `priceOutlookLeds.test.ts`
- [x] 2.7 Remove the Resources card and `CommandDomains`

## 3. Docs and verification

- [x] 3.1 Static mockups in `frontend/mockups/`
- [x] 3.2 Update `docs/design-system/AI_GUIDELINES.md`
- [x] 3.3 Frontend tests, lint and typecheck run for the commit; `openspec validate --strict`

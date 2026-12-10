# Dashboard card redesign

Written retroactively: the work was designed and reviewed in the preview, and committed as `76dab790`, before this change was recorded.

## Why

After the Power Flow, Load Balancer and fuse-telemetry redesigns, the rest of the Dashboard still used the old card language: the Grid & Financial card was a long text breakdown, the Resources card duplicated figures that the Power Flow card could show, the Load Balancer was a tab hidden inside Power Flow, the EV controls were a tab of the Resources card, and the 7-day price outlook was a min-max sparkline that exaggerated small differences. The LED elements also used unrelated sizes, so their blueprint grids never lined up with the cells.

## What Changes

- Dashboard: three equally tall columns. Left: Grid & Financial. Middle: Power Flow, then Load Balancer. Right: Battery & Strategy, then EV. Cards exist only when the device does; without a load balancer the EV card moves under Power Flow. The Resources (energy today) card is removed.
- Power Flow and Load Balancer are separate cards that share one load-balancer feed (no tab strip, auto-switch or warning dot). Power Flow gains a LIVE | VS FCST toggle that shows today's solar against the forecast and house load against the daily average.
- EV charging is its own card, with a goal pill and dropdown and an LED target bar that is dragged to set the goal.
- Grid & Financial is rebuilt: KPI strip, timeframe menu, scrubbable cost chart, always-visible ledger, SPOT / ALL-IN / EV pills and a details (audit) drawer.
- One LED grid for the app (12 px cells, 3 px gap, 15 px pitch). Blueprint grids are off by default and only LED frames turn them on, aligned so the lines run through the gaps. EV, Load Balancer and price-outlook bars grow in whole LEDs with the available width.
- Load Balancer card: points stacked, one-line phase rows, history moved into a details drawer that loads it only while open.
- Battery & Strategy: compact held-back legend, reserve notice in the status line, and the 7-day price outlook as a dot-matrix chart scaled from 0.
- Wide screens: the content next to the sidebar is zoomed 1.2x from 1824 px viewport width; chart pointer handling and element measurement are corrected for the zoom.
- The Schedule chart card, Executor panel header corner and accent text token follow the new card language.

## Capabilities

### New Capabilities

- `led-grid-standard`: the LED pitch, grid alignment rules and width-growing bars.
- `wide-screen-content-zoom`: the 1.2x zoom, its breakpoint and the measurement rules inside it.

### Modified Capabilities

- `dashboard-layout`: three equal columns placed by available devices; shared card language.
- `battery-strategy-card`: compact legend, reserve line, dot-matrix outlook (the sparkline requirements are removed).
- `ev-dashboard-card`: its own card instead of a Resources tab; goal pill and LED target bar.
- `dashboard-ev-display`: the Resources card is removed; house average moves to Power Flow.
- `powerflow-card`: LIVE | VS FCST toggle; backdrop grid statement.
- `powerflow-load-balancer-tab`: tabs are gone; a separate Load Balancer card with a details drawer.
- `load-balancer-executor-panel`: Dashboard card layout of the points, chips and rounded header.
- `dashboard-connection-resilience`: reconnect refetch for the EV card.
- `grid-financial-wear-display`: KPI strip, ledger, timeframe menu, pills, drawer and scrubbing.
- `cost-card-import-price-averages`: averages shown as pills.
- `stabilization-hygiene`: file reference follows the split of `CommandDomains`.

## Impact

- Frontend only: `pages/Dashboard.tsx`, `DashboardBento`, `gridFinancial/*`, `PowerFlowPanel`, `LoadBalancerCard`, `LoadBalancerCompactView`, `LoadBalancerDetailsDrawer`, `LoadHistoryStrip`, `EvCard`, `evCard/*`, `EVChargingCard`, `BatteryStrategyCard`, `PriceOutlookLeds`, `CostSeriesChart`, `ChartCard`, `FuseTelemetry`, `lib/ledGrid`, `lib/useLedAlignedGrid`, `lib/priceOutlookLeds`, `lib/uiZoom`, `lib/chartUiZoom`, `lib/gridFinancial`, `lib/evGoal`, `index.css`. `CommandDomains` and `PowerFlowTabs` are removed.
- No backend, API, configuration, database or dependency change.
- Docs: `docs/design-system/AI_GUIDELINES.md` (LED grid standard, dashboard layout, wide-screen zoom, price outlook).
- Static mockups were added in `frontend/mockups/`.

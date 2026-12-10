# Design

## Context

The Dashboard was a four-cell bento (Grid, Power Flow with a Load Balancer tab, Battery & Strategy, Resources with an EV tab). The earlier redesigns gave Power Flow, the fuse view and the schedule header an industrial look: hairline cards, tracked uppercase titles, corner brackets and LED cells. The remaining cards and the LED elements did not share a common size, so their grids could not line up.

## Goals / Non-Goals

**Goals:** one card language for the whole Dashboard, cards that exist only when the device does, LED elements on one grid, honest scales, a usable wide-screen layout.

**Non-Goals:** backend or API changes, a new command bar (the bar is unchanged), changing balancer or planner decisions.

## Decisions

### 1. Three equally tall columns, placed by devices
`DashboardBento` stretches three columns to the same height. Cards that can absorb space grow (Grid & Financial, Load Balancer, Battery & Strategy); Power Flow keeps the height its width gives it. Without a load balancer the EV card moves under Power Flow; without EV the Battery card fills the right column. Below `lg` the columns dissolve into one ordered list. The earlier 0.85 : 1.3 : 0.85 proportions stay.

### 2. Power Flow and Load Balancer are separate cards
A tab hid the balancer and needed auto-switching and a warning dot. As its own card it is always visible when present, and both cards read one feed (`useLoadBalancerStatus`): the plain status for the EV card, the status with live phase currents for the fuse view. The Resources card is removed because its figures belong where they are drawn: the VS FCST toggle compares today's solar with the forecast and house load with the daily average on the Power Flow modules, and EV has its own card.

### 3. One LED grid, grids only on LED frames
Cells are 12 px with a 3 px gap, a 15 px pitch, in CSS custom properties and in `lib/ledGrid.ts` (a test keeps them equal). The blueprint grid of `CornerFrame` is off by default: grids behind text-only content looked decorative and clashed with the LED pitch. Only frames that hold an LED row (EV bar, Load Balancer points, price outlook) turn it on, and `useLedAlignedGrid` measures the row's first two cells so the lines run through the middle of the gaps. Measuring from the DOM keeps this true at any width and zoom. Pitch and offsets stay whole pixels, because fractions drift against the grid.

### 4. Bars grow in whole LEDs
A bar that stopped at 20 cells left empty space on wide cards. Bars now take as many whole LEDs as fit (never fewer than 20); an unmeasured width counts as 20, which also keeps jsdom tests stable. Meaning does not change with length: the Load Balancer keeps about 70 % of the cells for the rated zone and any overload lights at least one overload cell; EV goals keep their 5 % steps and only the display gets finer; the price outlook widens its bars (largest width w >= 2 with gap max(1, floor(w/2)) such that 7w + 6g fits) and centres them in whole empty columns. A row too narrow for 20 cells at the standard pitch shrinks to the largest whole-pixel pitch that fits, and the Load Balancer falls back to a two-line phase row.

### 5. Price outlook scaled from 0
The sparkline ran from the cheapest to the dearest day, so a 3 % difference looked like a collapse. The dot-matrix chart has 8 rows scaled from 0 (rows = price / dearest price x 8), so bar heights compare honestly. A partial top cell lights at half brightness from a fraction of 0.25, any positive price lights at least one cell, zero and negative prices light none (their label stays). The dashed reference line is the 14-day trailing average snapped to the nearest grid line on the same scale. Today's top lit cell is outlined in the text colour, because an outline in the bar's own colour vanishes on a lit cell.

### 6. Load Balancer history lives in a drawer
An hour of history for every point in the card body would make the card tall and fetch data nobody is looking at. The card shows the live points and chips; a DETAILS drawer (the same slide-up pattern as the Grid & Financial audit drawer) fetches the last hour only while open and links to the Executor page, which keeps its full charts.

### 7. Wide-screen zoom of 1.2
Above 1824 px the area next to the sidebar is CSS-zoomed (the sidebar is outside it). 1.2 turns the 15 px pitch into exactly 18 device pixels, which keeps grid lines in the LED gaps; 1.25 or 1.5 would not. The breakpoint is where the zoomed area, (viewport - 96) / 1.2 = 1440 px, fills the 1400 px page container with its padding, so below it nothing changes. The dashboard maximum width rises from 1400 to 1700 px when zoomed.

Inside the zoom, `getBoundingClientRect()` and pointer positions are in screen pixels while CSS lengths, `offsetWidth` and ResizeObserver sizes are in layout pixels. Code that mixes them divides the rect by `uiZoomOf(el)` (`layoutSize` for sizes); `lib/chartUiZoom.ts` shrinks pointer coordinates for Chart.js; viewport-height lengths divide by `var(--ui-zoom)`; fixed tooltips use layout coordinates. Elements portalled to the body are outside the zoom. Pure rect-versus-rect or pointer-versus-rect fractions need nothing.

### 8. Grid & Financial hierarchy
Net cost, saving versus grid-only and the import/export balance are read first, so they are a KPI strip; the chart follows; the money lines are a ledger that is always visible instead of a collapsed breakdown; averages and the EV figure are pills; everything else (tariff, battery wear, comparison details, hindsight, notes) is in the details drawer. The timeframe is a menu because five segments no longer fit beside the new header.

## Risks / Trade-offs

- [CSS `zoom` is a non-standard property] -> only applied on wide viewports; below the breakpoint nothing changes.
- [A removed card is a visible change for users who relied on "energy today"] -> the figures remain on the Power Flow modules (VS FCST) and in the Grid & Financial ledger.
- [Tests in jsdom measure widths as 0] -> an unmeasured width resolves to the standard 20-cell layout.

## Migration Plan

None: frontend only, no configuration or data change. The `darkstar-powerflow-tab` and Resources tab `localStorage` keys are no longer read. Roll back by reverting the commit.

## Open Questions

None.

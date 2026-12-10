# Darkstar Design System — AI Guidelines

> **SSOT**: [`frontend/src/index.css`](file:///frontend/src/index.css)
> **Preview**: Run `pnpm run dev` and navigate to `/design-system`

---

## Color Usage

### Flair Colors (Same in Light/Dark Mode)

| Color                         | Variable                                      | Use Case                                                                                                                                                                                                                                                                                                                                        |
| ----------------------------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Accent** (Gold)             | `--color-accent`                              | Primary actions, highlights, active states                                                                                                                                                                                                                                                                                                      |
| **Good** (Green)              | `--color-good`                                | Success, positive values, profits                                                                                                                                                                                                                                                                                                               |
| **Warn** (Amber)              | `--color-warn`                                | Warnings, caution states                                                                                                                                                                                                                                                                                                                        |
| **Bad** (Red)                 | `--color-bad`                                 | Errors, negative values, critical alerts                                                                                                                                                                                                                                                                                                        |
| **Water** (Blue)              | `--color-water`                               | Water heating related                                                                                                                                                                                                                                                                                                                           |
| **House** (Teal)              | `--color-house`                               | House load, consumption                                                                                                                                                                                                                                                                                                                         |
| **Grid** (Slate)              | `--color-grid`                                | Grid import/export                                                                                                                                                                                                                                                                                                                              |
| **Peak** (Pink)               | `--color-peak`                                | Peak pricing periods                                                                                                                                                                                                                                                                                                                            |
| **Night** (Cyan)              | `--color-night`                               | Night/off-peak periods                                                                                                                                                                                                                                                                                                                          |
| **AI** (Violet)               | `--color-ai`                                  | AI/smart features, automation                                                                                                                                                                                                                                                                                                                   |
| **Radar mint / gold / coral** | `--color-radar-{mint,gold,coral}` and `-halo` | Fuse heat and balancer state: state badge, reason line, heat strips, device lanes and give-way chips. Core = lines and text, halo = glow and fills. Tailwind: `text-radar-mint`, `bg-radar-gold/10`, `text-radar-coral-halo`. Dark: mint `#64e8b2`/`#2dd4a0`, gold `#fae06b`/`#f2b938`, coral `#ff834d`/`#ff5722`; light mode uses darker variants for contrast                                                   |
| **Phase L1 / L2 / L3**        | `--color-phase-{l1,l2,l3}`                    | Phase identity: cyan, violet, pink. Used in the history charts (lines, end-of-line values, heat strip row labels, tooltips), never for status and not in the LED telemetry. Tailwind: `text-phase-l1`. Dark: `#38bdf8` `#c084fc` `#f472b6`; light mode uses `#0369a1` `#7e22ce` `#be185d` (AA on the light canvas) |
| **Fuse LED telemetry** | `--color-lb-*` | Protection point view only: `led`, `cell-off`, `threshold`, `zone`, `hazard`, `hazard-ink`, `track`, `bracket`, `tick`. Tailwind: `bg-lb-led` etc. |
| **Power flow** | `--color-pf-*` | Power-flow card only: node colours with `-dim` (unlit cells), idle tones, `bus` (idle lines), `gridline` (backdrop grid) |

### Surface Colors (Different per Theme)

| Color              | Use                       |
| ------------------ | ------------------------- |
| `--color-canvas`   | Page background           |
| `--color-surface`  | Card/panel backgrounds    |
| `--color-surface2` | Nested/secondary surfaces |
| `--color-line`     | Borders, dividers         |
| `--color-text`     | Primary text              |
| `--color-muted`    | Secondary/helper text     |

---

## Typography Rules

Use Tailwind classes:

- **Headings**: `text-4xl` (28px), `text-3xl` (24px), `text-2xl` (18px)
- **Body**: `text-lg` (14px), `text-base` (12px)
- **Small**: `text-sm` (11px), `text-xs` (10px)

Line-heights are built into the Tailwind config.

---

## Component Classes

### Buttons

```tsx
<button className="btn btn-primary">Primary</button>
<button className="btn btn-secondary">Secondary</button>
<button className="btn btn-danger">Danger</button>
<button className="btn btn-ghost">Ghost</button>
<button className="btn btn-primary btn-pill">Pill</button>
```

For dynamic colors (when color is a prop):

```tsx
<button
  className="btn btn-pill btn-dynamic"
  style={{ '--btn-bg': color, '--btn-text': textColor } as React.CSSProperties}
>
```

### Banners

```tsx
<div className="banner banner-info">Info message</div>
<div className="banner banner-success">Success</div>
<div className="banner banner-warning">Warning</div>
<div className="banner banner-error">Error</div>
<div className="banner banner-purple">Special (shadow mode)</div>
```

### Badges

```tsx
<span className="badge badge-good">Online</span>
<span className="badge badge-warn">Pending</span>
<span className="badge badge-bad">Offline</span>
<span className="badge badge-muted">N/A</span>
```

### Form Inputs

```tsx
<input type="text" className="input" placeholder="..." />
```

### SoC Stepper

Shared target selector for Top Up and EV Charge (`components/ui/SocStepper.tsx`, classes `.soc-stepper*`):

```tsx
<SocStepper
  value={target}
  min={minSoc}
  max={100}
  onChange={setTarget}
  label="Top Up target"
/>
```

− / + move 15 percentage points (clamped to min–max); tapping the value opens a number input (Enter/blur commits, Esc cancels, invalid input keeps the old value). Pure helpers `clampSoc` / `parseSocInput` live in `components/ui/socStepper.ts`. For other integer values pass `step` and `unit`, e.g. `step={1} unit="d"` for days. Inside a `.qa-popover` the stepper renders at touch size automatically.

### Quick Action (button + popover)

Command bar controls (`components/ui/QuickAction.tsx`, classes `.qa-*`). One button shows icon, label and current value; tapping opens a popover with the settings and a Start/Stop button. Below 640px the popover is a bottom sheet. Closes on ✕, Esc or an outside tap.

```tsx
<QuickAction
  label="Top Up"
  icon={BatteryCharging}
  tone="good"
  title="Battery Top Up"
  active={isActive}
  value="60%"
>
  {(close) => (
    <>
      <QuickActionSection label="Charge battery to">
        <QuickActionChips
          label="Top Up target"
          options={presets}
          value={target}
          onChange={setTarget}
        />
      </QuickActionSection>
      <button className="qa-submit" onClick={() => start().then(close)}>
        Start
      </button>
    </>
  )}
</QuickAction>
```

- `tone`: `accent` | `good` | `ai` | `water` | `warn` — drives border, text and the active fill.
- `active`: filled button with the tone colour; put the live status (target, countdown) in `value`.
- `.qa-submit` is the primary action; `data-variant="stop"` makes it the red Stop button.
- `.qa-select` for dropdowns, `.qa-levels` / `.qa-level` for a tap-to-apply list (Risk / Water levels).
- Touch targets: buttons, chips and rows are ≥ 44px high on mobile.

### Text On Accent

Gold (`bg-accent`) fills need dark text in both themes. Use `text-on-accent`, never `text-surface-elevated` or `text-canvas` (those turn white in light mode).

```tsx
<button className="bg-accent text-on-accent">Configure Goal</button>
```

Accent-coloured text on a surface (chips, links such as DETAILS) uses `text-accent-ink`: a dark amber in light mode, the plain gold in dark mode. The plain gold is unreadable on the light canvas.

### LED Grid Standard

All LED elements share one grid: square cells of 12 px, a 3 px gap, a 15 px pitch (`--led-cell`, `--led-gap`, `--led-pitch` in `index.css`, mirrored in `lib/ledGrid.ts`; `ledGrid.test.ts` fails when they differ). Never size LEDs with other numbers.

- `CornerFrame` (hairline border and corner brackets) has **no blueprint grid by default**. Only frames that hold an LED row turn it on (`grid`): the EV target bar, each Load Balancer point and the 7-day price outlook. Text and chart frames stay plain.
- The grid is aligned to the LEDs with `useLedAlignedGrid`: it measures the row marked `data-led-grid` (first two cells) and the frame, so the grid lines run through the middle of the gaps and every LED sits centred in its square, at any width and zoom. Put `data-led-grid` on the LED row and pass the hook's ref and style to the frame.
- Pitch and offsets are whole pixels (fractions drift against the grid). A row too narrow for its cells at the standard pitch shrinks to the largest whole-pixel pitch (`useLedFit`, `fitLedPitch`, `ledPitchVars`).
- Bars grow in whole LEDs with the available width, never below 20 (`ledTotalForWidth`; an unmeasured width gives 20). Meaning stays proportional: the Load Balancer keeps about 70 % of the cells for the rated zone (any overload lights at least one overload cell), the EV goal keeps its 5 % steps (only the display gets finer), the price outlook widens its bars by whole cells.
- Rows inside an LED frame are multiples of the pitch (a Load Balancer phase row is two pitches), so grid squares and text rows line up.

### Dashboard Layout

`components/DashboardBento.tsx` places the cards in three equally tall columns (0.85 : 1.3 : 0.85) from `lg`:

| Column | Cards |
|--------|-------|
| Left | Grid & Financial |
| Middle | Power Flow, then Load Balancer (when the balancer is available) |
| Right | Battery & Strategy, then EV (when an EV charger and the balancer exist) |

- Cards exist only when their device does. Without a load balancer the EV card moves under Power Flow; without EV the Battery card fills the right column. There is no Resources (energy today) card: solar and house totals are on the Power Flow modules (LIVE | VS FCST toggle), EV has its own card.
- Cards that can absorb space grow (Grid & Financial, Load Balancer, Battery & Strategy, EV under Power Flow); Power Flow keeps the height its width gives it. Pin footers with `mt-auto`.
- Below `lg` the columns dissolve into one list: Power Flow, Grid & Financial, Battery & Strategy, Load Balancer, EV.
- Every card header is the same: icon tile (`h-5 w-5 rounded-md`), tracked uppercase title (`text-[10px] font-bold uppercase tracking-[0.14em]`), outlined chips or controls on the right, `min-h-6`. Groups inside a card are `CornerFrame`s; slide-up drawers (`.gf-drawer`: Grid & Financial audit, Load Balancer details) clip to the card and make the content behind them `inert`.
- Grid & Financial reads top to bottom: KPI strip (net, DS vs grid, import/export balance), cost chart, always-visible ledger with row lines, footer pills (SPOT, ALL-IN, EV) and DETAILS. Brackets, boxes and row lines only, no blueprint grid.

### Wide-Screen Zoom

From a 1824 px viewport the page area next to the sidebar is CSS-zoomed 1.2× (`.app-zoom`, `--ui-zoom`; the sidebar is outside it). 1.2 makes the 15 px pitch exactly 18 device pixels, so grid lines stay in the LED gaps; do not change it to another factor. The dashboard's maximum width is `--page-max` (1400 px, 1700 px when zoomed). `UI_ZOOM` and `UI_ZOOM_MIN_VIEWPORT` in `lib/uiZoom.ts` mirror the CSS.

Rules for code inside the zoomed area:

- Measured rectangles and pointer positions are in screen pixels, CSS lengths, `offsetWidth` and ResizeObserver sizes in layout pixels. When mixing them, divide the rectangle by `uiZoomOf(el)`, or use `layoutSize(el)` / `useElementWidth` / `useElementSize`. Rect-against-rect and pointer-against-rect fractions need nothing.
- Chart.js pointer events are normalised by `lib/chartUiZoom.ts` (loaded in `chart-setup.ts`); do not add your own correction on top.
- Divide viewport-height lengths by the zoom: `h-[calc(100vh/var(--ui-zoom))]`, `max-h-[calc(70vh/var(--ui-zoom))]`.
- `position: fixed` tooltips inside the area use layout coordinates (rect ÷ zoom, as in `BatteryStrategyCard`).
- Portals rendered into `<body>` are outside the zoom and measure at 1 (`uiZoomOf` handles this).

### Battery Stack

Horizontal capacity bar split into layers (`.battery-stack*`, used by the Battery & Strategy card, 20 px high). The legend below is compact label · value pairs (the kWh unit only on Tradable), muted for empty zones; the price reserve notice is a line of the SoC frame's status row, not a box. Each zone sets `--zone-color` to a colour variable; the zone is tinted, `.battery-stack-fill` is the solid part below the current SoC. Markers sit outside the track.

```tsx
<div className="battery-stack">
  <div className="battery-stack-track">
    <div className="battery-stack-zone" style={{ width: '20%', '--zone-color': 'var(--color-warn)' } as React.CSSProperties}>
      <div className="battery-stack-fill" style={{ width: '40%' }} />
    </div>
  </div>
  <div className="battery-stack-marker bg-accent" style={{ left: '45%' }} />
</div>
<span className="battery-stack-swatch" style={{ '--zone-color': 'var(--color-warn)' } as React.CSSProperties} />
```

### Price Bars

The 7-day price outlook is a dot-matrix chart on the LED grid (`components/PriceOutlookLeds.tsx`, maths in `lib/priceOutlookLeds.ts`), in a `CornerFrame` with an aligned grid:

- 8 rows of cells, lit from the bottom, **scaled from 0** (rows = price ÷ dearest price × 8), so small differences stay small. A partial top cell is half bright from a fraction of 0.25; any positive price lights at least one cell; zero or negative lights none (the label stays); equal prices fill the chart.
- Cells are coloured by price level (`good` cheap, `warn` normal, `bad` expensive, `muted` unknown). Today's top lit cell is outlined in the text colour (an outline in the bar's colour vanishes on a lit cell).
- The dashed reference line is the 14-day trailing average, snapped to a grid line and spanning the bars.
- Bars are 2 cells wide on 20 columns and widen by whole cells with the frame (largest w ≥ 2 with gap max(1, ⌊w/2⌋) such that 7 bars fit), centred with whole empty columns. The skeleton uses the same grid.
- The `/design-system` page demos it with sample data and its loading skeleton.

### Cost Chart

`components/CostSeriesChart.tsx` draws the running net cost (green when earning, red when paying) over faint import/export bars, from `/api/energy/cost-series`. Animations (`.cost-chart-reveal`, `.cost-chart-area`, `.cost-chart-bar`) are switched off under `prefers-reduced-motion`.

Slots left out of the DS versus grid-only comparison are marked with `.cost-chart-excluded`: a muted, diagonally hatched band with dashed edges over the excluded span, drawn under the lines (`data-testid="cost-excluded-span"`), so the exclusion never relies on colour alone. DS and Grid-only lines stay unconnected across it. Hovering or focusing a bucket that overlaps a band adds a `text-warn` readout line ("Not compared: EV charger not measured (08:15–12:15)"). In the coverage text of the bill details, one `text-warn` line per reason group follows the "N excluded" count (largest first, two groups, then "and N more reasons"). Reason codes from the backend are never shown raw; `lib/costExclusion.ts` maps them to fixed phrases, with "not compared" as the fallback.

Slots kept in the comparison while a device or the load was not measured are marked with `.cost-partial-band`: a lighter hatch with dotted edges (`data-testid="cost-partial-span"`), distinct from the excluded band, and the DS and Grid-only lines run unbroken through it. The bill details add one `text-warn` line per component ("EV not measured for 26 h 15 min (Nov 9 10:00-Nov 10 12:15)", `lib/costExclusion.ts` `buildPartialNotes`).

Axis labels are laid out against the measured chart width (`lib/costAxisTicks.ts`): a label that would overlap another moves to the other row or is omitted, with the axis ends and the repeated-hour labels (`02+2`, `02+1` on a DST fall-back day) placed first, so labels never overlap at any width. Time ranges use an en dash without spaces (`08:15–12:15`).

### Charts On Canvas

Canvas charts cannot use Tailwind classes. Read colours from the tokens at draw time with `lib/chartTokens.ts` (`token('good', alpha)`), and redraw when the `.dark` class on `<html>` changes. Glows (`shadowBlur`) only in dark mode. Times on axes and readouts are always 24h.

### Protection History Charts

The Executor Load Balancer panel draws per-point history with hand-written SVG, not Chart.js (`components/PointHistoryChart.tsx` for phase current and heat, `components/DeviceLanes.tsx` for device actions; layout in "Executor Load Balancer Panel" below, showcase in `/design-system`). They follow these rules:

- Phases L1, L2 and L3 use the identity tokens `--color-phase-l1`, `-l2`, `-l3` (`text-phase-l1` etc.; sky, violet and pink in dark mode, deeper shades in light mode), the same on the chart lines, live values, heat strip rows and the tooltip. Never reuse status colours (mint, gold, coral) for a phase.
- Status is shown by zones, not line colour: the rating is a solid reference, the ramp-up target a dashed `muted` line labelled with its value, and the point's action level is labelled "act N%" on the heat strip.
- Relief is a shaded span labelled "RELIEF −X A", not a legend entry. Consecutive relief minutes merge into one span.
- Missing readings are gaps: lines break and never drop to zero; hatched "NO DATA" spans mark them. A range with no samples shows "No history recorded yet for this range" instead of empty axes.
- Glow only in dark mode (`.radar-glow`), 24 h times in the configured timezone, SVG ids via `useId`, and no animation.

### Power Flow Card

`components/PowerFlowCard.tsx` (geometry in `lib/powerFlowGeometry.ts`, type sizes in `lib/powerFlowType.ts`, backdrop in `PowerFlowGrid.tsx`, showcase in `/design-system`):

- Two rows of nodes in C-shaped brackets around one central bus. Layout positions are whole pixels, so the grid, the "+" marks and the idle lines coincide at every width.
- One backdrop grid behind the schematic (`PowerFlowPanel`; its own grid, anchored to the bus and node columns, not the LED pitch), all lines equally faint, "+" marks on the bus at each column centre and midway. Idle lines must stay clearly stronger than the grid.
- Single corners are 45° chamfers, a line reached from both sides is a plain T. Chevrons show the flow direction. A node above 0.05 kW is active and always has a drawn line.
- Glow is ambient and dark mode only: a crisp core, a tight blurred glow, a very faint wide wash, and a faint halo behind active nodes. The values are named constants (`CONDUIT_GLOW`, `CONDUIT_HALO`, `NODE_GLOW`).
- The right value (SoC, kWh) has the kW value's size and shrinks only when both do not fit. The status line has the title's size.
- Idle nodes are grey, but the SoC of the battery and of a connected EV stays in full colour. Unlit LED cells stay visible.
- Header (`PowerFlowPanel`): icon tile, "Power Flow" and a LIVE | VS FCST toggle (kept in `localStorage`). VS FCST turns the solar and house modules into today's total against the PV forecast / daily average ("12.0 of 20.0 kWh fcst · 60%", the LED bar shows the share; missing values are "—", never 0). Tapping either module toggles it.

### Fuse LED Telemetry

One section per protection point (`components/FuseTelemetry.tsx`, helpers in `lib/fuseTelemetry.ts`), shared by the Dashboard Load Balancer card and the Executor panel:

- Header: name, rating and a badge: STALE, `HEAT N%` (hazard stripes, only from the point's `fuse_safety_percent`), OVER RATING (amber, above the rating with a cooler fuse) or OK. Being over the rating for a short time is information, not an alarm.
- A row per phase: an LED bar of at least 20 cells, amps and heat. On 20 cells, cells 1–14 are 0–100 % of the rating, cell 15 marks the rating, the rest is the overload zone to about 142 %; longer bars keep the same shares (about 70 % rated) and any overload lights at least one overload cell. A small tick marks the ramp-up target. The thin track under the bar is heat.
- Stale readings: unlit cells and muted amps. LED glow only in dark mode (`.pf-led-lit`).
- Dashboard (`LoadBalancerCard` → `LoadBalancerCompactView`): its own card with the state chip (`FuseStatusChip`: NOMINAL, WATCHING HEAT, RELIEVING, STALE, OFF) in the header. The points are stacked, each in its own `CornerFrame` with an aligned grid; a phase is one line (label | LED bar over the heat track | amps over heat, two pitches high) and the bar grows in whole LEDs. Narrower than 387 px the phase falls back to two lines (text, bar, track). The footer holds the device chips (amber when cut, a green dot when running) and a DETAILS button; the drawer shows the last hour per point (fetched only while open) and a link to the Executor page. No headline number.

### Executor Load Balancer Panel

`components/LoadBalancerPanel.tsx` (data in `LoadBalancerStatusCard`, pure helpers in `lib/loadBalancerPanel.ts`, fixtures and all states in `/design-system`). Order: header (LOAD BALANCER, state badge, "updated Xs ago · tick N s" chip), reason line, one row per protection point (up to 4), device action lanes, give-way strip.

- **Header and reason**: the badge is OFF, STALE, RELIEVING, WATCHING HEAT or NOMINAL from the real state. The reason line (`reasonLine`) is built only from status data: worst point and phase, the devices being limited with their cut, heat with trend and action level. Never write text the data does not support.
- **Point row**: LED telemetry (two fifths), a 40 px gap and a thin divider, then the chart column (three fifths; stacked under the telemetry below 640 px). Chart header: a WORST marker when several points, the position (GRID FUSE, HOUSE FUSE, UNSPECIFIED) and "CARRIES …". The 1H / 6H / 24H selector appears once, in the first row, and drives all rows and the lanes.
- **History chart** (`PointHistoryChart`, SVG, ids via `useId`, 1:1 text scale from the measured width): phase identity colours for lines; the status is shown by zones, never by line colour: a coral tint above the rating, a faint gold band between the ramp-up target (dashed, `target_margin_percent`) and the rating, and a coral glow (dark mode only, `.radar-glow`) on segments over the rating. A faint band spans average to peak per phase (the history keeps the per-minute peak). Relief periods are shaded and labelled "RELIEF −X A" (`relief_max_a`); missing or stale samples are hatched "NO DATA" gaps that break the lines. Live values sit at the end of the lines, spaced so they never overlap.
- **Heat strip**: three rows (L1 to L3) under the chart, mint below 40 %, gold from 40 %, coral from the point's action level, with the current percentage and a trend arrow (↑ heating, ↓ cooling, → holding from `phase_heat_state`) and "act N%".
- **Hover and touch**: a vertical crosshair through every chart, heat strip and lane at the pointed time; the pointed chart shows a tooltip (time, per phase average / peak and heat, device values at that time). A tap outside the charts clears it. The hit area uses `touch-action: pan-y` so the page still scrolls.
- **Device lanes** (`DeviceLanes`, same gutters and range as the charts): EV charger = stepped applied setpoint (white), dashed planned target, faint measured draw, gold highlight where the setpoint is below the plan, "1P L<n>" tag in the phase colour for 1-phase relief, hatched FAIL-SAFE / PAUSED; shed load = bar (mint on, grey off, coral shed by the balancer); battery = stepped cap against the planned grid charge in kW. Each lane is labelled with the device name and shows its latest value at the right.
- **Give-way chips** (`GiveWayStrip`, `RichChipView`): in give-way order, "1 BATTERY grid charge 2.1 / 4 kW", "2 WATER OFF 3 kW (sensor)", "3 TESLA 16→10 A draws 9.6 A [1P L1]", "FAIL-SAFE 6 A". Cut, throttled, paused and shed chips are gold. Each chip is a button: its reason opens in a popover on hover, keyboard focus and tap (second tap, Esc or an outside tap closes). Below 640 px the chips wrap and cut ones come first.
- **Edge states**: stale point (unlit cells, muted amps, STALE badge, hatched gap), disabled (OFF badge, one line pointing to Settings → Load Balancing, no freshness chip), single point, four points (shorter charts), mobile and light mode.

### Loading States

```tsx
<div className="spinner" />
<div className="skeleton h-8 w-full" />
<div className="progress-bar">
  <div className="progress-bar-fill" style={{ width: '65%' }} />
</div>
```

---

## Dark/Light Mode Patterns

- **Banners**: Solid background in light mode, semi-transparent with border in dark mode
- **Button glows**: Only visible in dark mode (`.dark .btn-primary { box-shadow: ... }`)
- **Grain texture**: 10% opacity in light, 3% in dark

The theme is controlled by adding/removing `.dark` class on `<html>`.

---

## DO ✅ / DON'T ❌

### ✅ DO

- Use design system classes: `.btn-primary`, `.banner-warning`, `.badge-good`
- Use color variables: `text-accent`, `bg-surface`, `border-line`
- Use spacing tokens: `p-ds-4`, `gap-ds-2`, `m-ds-6`
- Use radius tokens: `rounded-ds-md`, `rounded-ds-lg`

### ❌ DON'T

- Use hardcoded colors: `bg-[#FFCE59]` → use `bg-accent`
- Use random radii: `rounded-xl` → use `rounded-ds-lg`
- Use inline styles for static colors: `style={{ color: 'red' }}` → use `text-bad`
- Duplicate CSS: define new classes in components → add to `index.css`

---

## Metric Cards

Fat left border pattern:

```tsx
<div className="metric-card-border metric-card-border-solar bg-surface p-4">
  <div className="text-xs text-muted uppercase">Solar</div>
  <div className="text-2xl font-bold text-text">4.2 kW</div>
</div>
```

Available borders: `solar`, `battery`, `house`, `water`, `grid`, `bad`

---

## Adding New Components

1. Define the CSS class in `frontend/src/index.css` under `@layer components`
2. Add showcase to `frontend/src/pages/DesignSystem.tsx`
3. Update this document
4. Commit with message: `feat(design): add [component name] component`

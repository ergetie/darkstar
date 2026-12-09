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
| **Radar mint / gold / coral** | `--color-radar-{mint,gold,coral}` and `-halo` | Fuse radar only (see "Fuse Radar"). Core = lines and text, halo = glow and fills. Tailwind: `text-radar-mint`, `bg-radar-gold/10`, `text-radar-coral-halo`. Dark: mint `#64e8b2`/`#2dd4a0`, gold `#fae06b`/`#f2b938`, coral `#ff834d`/`#ff5722`; light mode uses darker variants for contrast                                                   |
| **Phase L1 / L2 / L3**        | `--color-phase-{l1,l2,l3}`                    | Phase identity: cyan, violet, pink. Used for every L1/L2/L3 label (radar spoke labels on Dashboard and Executor, chart lines, end-of-line values, heat strip row labels, tooltips) and never for status. Tailwind: `text-phase-l1`. Dark: `#38bdf8` `#c084fc` `#f472b6`; light mode uses `#0369a1` `#7e22ce` `#be185d` (AA on the light canvas) |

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

### Battery Stack

Horizontal capacity bar split into layers (`.battery-stack*`, used by the Battery & Strategy card). Each zone sets `--zone-color` to a colour variable; the zone is tinted, `.battery-stack-fill` is the solid part below the current SoC. Markers sit outside the track.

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

7-day price outlook (`.price-sparkline`, `-plot`, `-bars`, `-col`, `-bar`, `-ref`, `-labels`). Bars are coloured by price level (`bg-good` cheap, `bg-warn` normal, `bg-bad` expensive, `bg-muted` unknown); `-ref` is the dashed average line. Add `.price-sparkline-fill` to let it grow into the remaining height of a flex column.

### Cost Chart

`components/CostSeriesChart.tsx` draws the running net cost (green when earning, red when paying) over faint import/export bars, from `/api/energy/cost-series`. Animations (`.cost-chart-reveal`, `.cost-chart-area`, `.cost-chart-bar`) are switched off under `prefers-reduced-motion`.

Slots left out of the DS versus grid-only comparison are marked with `.cost-chart-excluded`: a muted, diagonally hatched band with dashed edges over the excluded span, drawn under the lines (`data-testid="cost-excluded-span"`), so the exclusion never relies on colour alone. DS and Grid-only lines stay unconnected across it. Hovering or focusing a bucket that overlaps a band adds a `text-warn` readout line ("Not compared: EV charger not measured (08:15–12:15)"). In the coverage text of the bill details, one `text-warn` line per reason group follows the "N excluded" count (largest first, two groups, then "and N more reasons"). Reason codes from the backend are never shown raw; `lib/costExclusion.ts` maps them to fixed phrases, with "not compared" as the fallback.

Slots kept in the comparison while a device or the load was not measured are marked with `.cost-partial-band`: a lighter hatch with dotted edges (`data-testid="cost-partial-span"`), distinct from the excluded band, and the DS and Grid-only lines run unbroken through it. The bill details add one `text-warn` line per component ("EV not measured for 26 h 15 min (Nov 9 10:00-Nov 10 12:15)", `lib/costExclusion.ts` `buildPartialNotes`).

Axis labels are laid out against the measured chart width (`lib/costAxisTicks.ts`): a label that would overlap another moves to the other row or is omitted, with the axis ends and the repeated-hour labels (`02+2`, `02+1` on a DST fall-back day) placed first, so labels never overlap at any width. Time ranges use an en dash without spaces (`08:15–12:15`).

### Charts On Canvas

Canvas charts cannot use Tailwind classes. Read colours from the tokens at draw time with `lib/chartTokens.ts` (`token('good', alpha)`), and redraw when the `.dark` class on `<html>` changes. Glows (`shadowBlur`) only in dark mode. Times on axes and readouts are always 24h.

### Protection History Charts

The Executor Load Balancer panel draws per-point history with hand-written SVG, not Chart.js (`components/PointHistoryChart.tsx` for phase current and heat, `components/DeviceLanes.tsx` for device actions; layout in "Executor Load Balancer Panel" below, showcase in `/design-system`). They follow these rules:

- Phases L1, L2 and L3 use the identity tokens `--color-phase-l1`, `-l2`, `-l3` (`text-phase-l1` etc.; sky, violet and pink in dark mode, deeper shades in light mode), the same on the radar labels, chart lines, live values, heat strip rows and the tooltip. Never reuse status colours (mint, gold, coral) for a phase.
- Status is shown by zones, not line colour: the rating is a solid reference, the ramp-up target a dashed `muted` line labelled with its value, and the point's action level is labelled "act N%" on the heat strip.
- Relief is a shaded span labelled "RELIEF −X A", not a legend entry. Consecutive relief minutes merge into one span.
- Missing readings are gaps: lines break and never drop to zero; hatched "NO DATA" spans mark them. A range with no samples shows "No history recorded yet for this range" instead of empty axes.
- Glow only in dark mode (`.radar-glow`), 24 h times in the configured timezone, SVG ids via `useId`, and no animation.

### Fuse Radar

Tri-phase radar per protection point (`components/FuseRadar.tsx`, helpers in `lib/fuseRadar.ts`, showcase in `/design-system`). One radar per point, `viewBox` 186×170, centre (93,100):

- Rings at 50 % (faint), the ramp-up target (dashed, `target_margin_percent`, 85 % default) and the fuse rating (solid); 15° ticks. Spokes L1 top, L2 150°, L3 30°. A vertex sits at `amps / rating × R100`, clamped to 0.08–1.16.
- The triangle has per-edge gradients and a clipped, tinted interior. Around each spoke a heat arc (r = 63, ±44° × heat %) with 80 % ticks; heat 0 shows only the empty track.
- Load colour: mint below the ramp-up target, gold up to the rating, coral above it. Heat colour: mint below 40 %, gold from 40 %, coral at the point's own intervention percent (`fuse_safety_percent`). Short blend bands between tones; stale readings turn grey.
- Colours come from the radar tokens only (`rgb(var(--color-radar-…))`, mixed with `color-mix` in `style`, never hardcoded hex). Glow is three layers (wide blur σ 6.5 at .36, tight blur σ 2 at .52, sharp core) and the blur layers (`.radar-glow`) exist only in dark mode; light mode draws the sharp core only. There is no white pinpoint on the vertices.
- Filter and gradient ids use `useId`, so several radars can share a page.
- Below the radar a callout names the worst phase: "L2 · 6.5 A FREE", "L2 · +1.5 A OVER · HEAT 50%" or "L2 · HEAT 45%". An overload is information, not an alarm; the header badge only says RELIEVING while the balancer intervenes (NOMINAL, WATCHING HEAT, RELIEVING, STALE, OFF).
- Dashboard (`LoadBalancerCompactView`): header, radars side by side (2×2 for three or four points), callouts and device chips; cut, paused or shed devices are gold ("Tesla · 16→10 A"). Executor: see "Executor Load Balancer Panel" below.
- Spoke labels L1, L2, L3 use the phase identity colours; thresholds (ring, load and heat colours) always come from props (`target_margin_percent`, the point's `fuse_safety_percent`), the `DEFAULT_*` constants are only fallbacks. While readings are stale the radar is grey and its amps read "—" (`hideAmps`), and the callout says READINGS STALE.
- Every radar has an `aria-label` with its amps and heat; the SVG has no animation.

### Executor Load Balancer Panel

`components/LoadBalancerPanel.tsx` (data in `LoadBalancerStatusCard`, pure helpers in `lib/loadBalancerPanel.ts`, fixtures and all states in `/design-system`). Order: header (LOAD BALANCER, state badge, "updated Xs ago · tick N s" chip), reason line, one row per protection point (up to 4), device action lanes, give-way strip.

- **Header and reason**: the badge is OFF, STALE, RELIEVING, WATCHING HEAT or NOMINAL from the real state. The reason line (`reasonLine`) is built only from status data: worst point and phase, the devices being limited with their cut, heat with trend and action level. Never write text the data does not support.
- **Point row**: radar column 200 px, a 40 px gap and a thin divider, then the chart column (stacked under the radar below 640 px). Chart header: badges (RELIEVING −X A from `relief_a`, WORST when several points, STALE · L<n> NO UPDATE <age>, else OK), the position (GRID FUSE, HOUSE FUSE, UNSPECIFIED) and "CARRIES …". The 1H / 6H / 24H selector appears once, in the first row, and drives all rows and the lanes.
- **History chart** (`PointHistoryChart`, SVG, ids via `useId`, 1:1 text scale from the measured width): phase identity colours for lines; the status is shown by zones, never by line colour: a coral tint above the rating, a faint gold band between the ramp-up target (dashed, `target_margin_percent`) and the rating, and a coral glow (dark mode only, `.radar-glow`) on segments over the rating. A faint band spans average to peak per phase (the history keeps the per-minute peak). Relief periods are shaded and labelled "RELIEF −X A" (`relief_max_a`); missing or stale samples are hatched "NO DATA" gaps that break the lines. Live values sit at the end of the lines, spaced so they never overlap.
- **Heat strip**: three rows (L1 to L3) under the chart, mint below 40 %, gold from 40 %, coral from the point's action level, with the current percentage and a trend arrow (↑ heating, ↓ cooling, → holding from `phase_heat_state`) and "act N%".
- **Hover and touch**: a vertical crosshair through every chart, heat strip and lane at the pointed time; the pointed chart shows a tooltip (time, per phase average / peak and heat, device values at that time). A tap outside the charts clears it. The hit area uses `touch-action: pan-y` so the page still scrolls.
- **Device lanes** (`DeviceLanes`, same gutters and range as the charts): EV charger = stepped applied setpoint (white), dashed planned target, faint measured draw, gold highlight where the setpoint is below the plan, "1P L<n>" tag in the phase colour for 1-phase relief, hatched FAIL-SAFE / PAUSED; shed load = bar (mint on, grey off, coral shed by the balancer); battery = stepped cap against the planned grid charge in kW. Each lane is labelled with the device name and shows its latest value at the right.
- **Give-way chips** (`GiveWayStrip`, `RichChipView`): in give-way order, "1 BATTERY grid charge 2.1 / 4 kW", "2 WATER OFF 3 kW (sensor)", "3 TESLA 16→10 A draws 9.6 A [1P L1]", "FAIL-SAFE 6 A". Cut, throttled, paused and shed chips are gold. Each chip is a button: its reason opens in a popover on hover, keyboard focus and tap (second tap, Esc or an outside tap closes). Below 640 px the chips wrap and cut ones come first.
- **Edge states**: stale point (grey radar, "—" amps, READINGS STALE, STALE badge, hatched gap), disabled (OFF badge, one line pointing to Settings → Load Balancing, no freshness chip), single point, four points (shorter charts), mobile and light mode.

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

# Battery Strategy Card

## Purpose

Defines the BatteryStrategyCard component, which shows battery state of charge and target, strategy metrics (S-Index, cycles, held-back safety floor with price reserve) and a 7-day price outlook.

## Requirements

### Requirement: BatteryStrategyCard displays current SoC and target with color coding
The `BatteryStrategyCard` component (`frontend/src/components/BatteryStrategyCard.tsx`) SHALL display the current battery SoC (from `soc` prop) and the current slot target SoC (from `socTarget` prop) prominently, as large figures separated by an arrow. SoC SHALL be color-coded: green (`text-good`) when > 50%, amber (`text-warn`) when > 20%, red (`text-bad`) when ≤ 20%. Below the figures, the actual kWh SHALL be shown (e.g., "7.2 / 10.0 kWh"), with "—" for values that are unavailable.

#### Scenario: SoC shown in green when above 50%
- **WHEN** `soc` is 75
- **THEN** the SoC value is displayed in the `text-good` color

#### Scenario: SoC shown in amber when between 20% and 50%
- **WHEN** `soc` is 35
- **THEN** the SoC value is displayed in the `text-warn` color

#### Scenario: SoC shown in red when at or below 20%
- **WHEN** `soc` is 15
- **THEN** the SoC value is displayed in the `text-bad` color

#### Scenario: kWh display shown when battery capacity is known
- **WHEN** `batteryCapacity` is 10.0 and `soc` is 72
- **THEN** the card shows "7.2 / 10.0 kWh" below the SoC

### Requirement: BatteryStrategyCard displays strategy metrics in a vertical stack

The card SHALL display the battery cycles count in its header and, below the SoC section, the SoC-to-target figures in a frame whose status line carries the price reserve notice, the battery stack with its "Held back" figure and legend, and the 7-day price outlook, with the S-Index row pinned to the bottom of the card. Unavailable values SHALL display "—".

#### Scenario: All metrics show when data is available
- **WHEN** plannerMeta and batteryCycles are populated
- **THEN** cycles appear in the header, and the battery stack, price reserve notice and S-Index row display values

#### Scenario: Metrics show dash when data is unavailable
- **WHEN** plannerMeta is null
- **THEN** S-Index displays "—" and the battery stack area shows a loading placeholder

#### Scenario: Cycles shown in the header
- **WHEN** battery cycles data is available
- **THEN** the header shows it (e.g., "1.2 cycles today") and is empty when unavailable

#### Scenario: Metrics derive from planner data
- **WHEN** the metrics are rendered
- **THEN** they are derived from `plannerMeta`, `batteryCycles`, and `batteryCapacity`

#### Scenario: S-Index formatting
- **WHEN** `plannerMeta.s_index.effective_load_margin` (preferred) or `plannerMeta.s_index.risk_factor` is available
- **THEN** the S-Index is formatted as `×{value}` (e.g., "×1.42")

### Requirement: BatteryStrategyCard displays S-Index with inline decomposition
The card SHALL display the S-Index value on a single row together with a compact decomposition when available. When `plannerMeta.s_index` contains `avg_deficit`, the row SHALL also show, right aligned: `base {base_factor} · deficit +{contribution} · cold +{contribution}`, using 1.00 and 0.00 for missing parts. When `avg_deficit` is unavailable, only the `×{effective_load_margin}` value SHALL be shown.

#### Scenario: S-Index shown with decomposition on one row
- **WHEN** `plannerMeta.s_index.effective_load_margin` is 1.18 and `plannerMeta.s_index` contains `avg_deficit: 0.05`, `temp_adjustment: 0.03`, and `base_factor: 1.10`
- **THEN** the card displays "×1.18" and "base 1.10 · deficit +0.05 · cold +0.03" on the same row

#### Scenario: S-Index shown without decomposition when data missing
- **WHEN** `plannerMeta.s_index.effective_load_margin` is 1.18 but `avg_deficit` is not present
- **THEN** the card displays "×1.18" without a decomposition

#### Scenario: S-Index shows dash when unavailable
- **WHEN** `plannerMeta` is null or `plannerMeta.s_index` has no `effective_load_margin` or `risk_factor`
- **THEN** the card displays "—" for S-Index

### Requirement: BatteryStrategyCard displays a SOC context line
The card SHALL display a single-line context message below the SoC→Target display describing the current strategy intent. The message SHALL be derived from the schedule slot action and price outlook context. When insufficient data is available to derive a message, no context line SHALL be displayed.

#### Scenario: Context line shows charging intent
- **WHEN** the current slot action is `charge` and upcoming days have cheap prices
- **THEN** the context line reads "charging ahead of cheap D1→D3" or similar

#### Scenario: Context line shows discharge intent
- **WHEN** the current slot action involves export or discharge and prices are high
- **THEN** the context line indicates exporting or discharging

#### Scenario: No context line when data insufficient
- **WHEN** price outlook data is unavailable
- **THEN** no context line is displayed

---

### Requirement: BatteryStrategyCard shows all content without tab interaction
The card SHALL display SoC, metrics, and price outlook all in a single scrollable view. There SHALL be no tab toggle, no hidden sections, and no click required to see any content.

#### Scenario: All content visible on load
- **WHEN** the user views the BatteryStrategyCard
- **THEN** SoC, metrics grid, and price outlook are all visible without any click or tab selection

### Requirement: BatteryStrategyCard displays a stacked battery bar of what is held back

When `plannerMeta.s_index.safety_floor` has `min_soc_kwh` and `calculated_floor_kwh` and `batteryCapacity` > 0, the card SHALL display a horizontal battery bar whose width is the full battery capacity, split in order into zones: Min SoC, Deficit, Weather, Price, Tradable. Below it the card SHALL show "Held back" and a legend of zones.

#### Scenario: Floor without price reserve
- **WHEN** capacity is 10 kWh, `min_soc_kwh` 1.0, `calculated_floor_kwh` 3.0, `effective_reserve_kwh` 1.5 and `final_floor_kwh` 3.0
- **THEN** the zones are Min SoC 1.0, Deficit 1.5, Weather 0.5, Price 0.0, Tradable 7.0 kWh and "Held back" shows 3.0 kWh · 30%

#### Scenario: Deficit shown after the risk cap
- **WHEN** `effective_reserve_kwh` is larger than `calculated_floor_kwh - min_soc_kwh`
- **THEN** the Deficit zone equals `calculated_floor_kwh - min_soc_kwh`, Weather is 0, and the zones still add up to the floor

#### Scenario: Price reserve lifts the floor
- **WHEN** `calculated_floor_kwh` is 3.0 and `final_floor_kwh` is 5.5
- **THEN** the Price zone is 2.5 kWh, sitting after Weather, and "Held back" shows 5.5 kWh

#### Scenario: Price reserve already covered by the deficit floor
- **WHEN** `final_floor_kwh` equals `calculated_floor_kwh`
- **THEN** the Price zone is 0 and not drawn, and its legend entry is muted

#### Scenario: Bar filled to current SoC with markers
- **WHEN** the battery holds 4.0 kWh and the target SoC is 60%
- **THEN** the bar is filled up to 4.0 kWh across the zones, the target marker sits at 60% and the floor marker at the final floor

#### Scenario: Unavailable data
- **WHEN** `safety_floor` is missing or capacity is unknown
- **THEN** a placeholder is shown instead of the bar

#### Scenario: Zone sizing rules
- **WHEN** zones are computed
- **THEN** Deficit and Weather are the capped values that together equal `calculated_floor_kwh - min_soc_kwh`, where Deficit is the effective reserve (`effective_reserve_kwh`, falling back to `base_reserve_kwh`) limited to that amount and Weather is the remainder
- **AND** Price is only `max(0, final_floor_kwh - calculated_floor_kwh)`, so the zones do not add the full price reserve to the deficit because the planner combines the two floors with a maximum
- **AND** Tradable is `capacity - final floor`, never negative
- **AND** the final floor is `final_floor_kwh`, or `calculated_floor_kwh` when `final_floor_kwh` is absent

#### Scenario: Fill, markers and hover
- **WHEN** the bar is rendered
- **THEN** it is filled zone by zone up to the current SoC, with a marker for the target SoC and a second marker for the final floor
- **AND** zones smaller than 0.01 kWh are not drawn
- **AND** hovering a zone shows its name and kWh

#### Scenario: Held back figure and legend
- **WHEN** the bar is shown
- **THEN** below it the card shows "Held back" with the final floor in kWh and as a percentage of capacity
- **AND** a compact legend lists every zone as a label and value pair (the kWh unit is shown on the Tradable entry only), with each pair's name and kWh as its tooltip and zones holding no energy shown muted

#### Scenario: Loading placeholder
- **WHEN** the data is unavailable
- **THEN** a loading placeholder is shown instead of the bar

### Requirement: BatteryStrategyCard explains the price reserve in plain language

When `plannerMeta.s_index.safety_floor.price_reserve_reason` is present, the card SHALL display a price reserve notice as a compact line of the SoC frame's status line (shield icon, a one-sentence title and, where useful, a detail after a separator; the full text is its tooltip), for every reason. When the reason is missing, no notice SHALL be shown.

#### Scenario: Active reserve
- **WHEN** the reason is `active`, 2.5 kWh is applied, the unseen day is a Thursday, charging now costs 0.42 SEK/kWh and Thursday 0.95
- **THEN** the notice reads "Holding 2.5 kWh extra for Thursday" with "Cheaper to store it: charging now ~42 öre vs ~95 öre on Thursday"

#### Scenario: Active but covered
- **WHEN** the reason is `active` and `price_reserve_applied_kwh` is 0 with `price_reserve_kwh` 1.8
- **THEN** the title reads "1.8 kWh wanted for {weekday}, already covered by the safety buffer"

#### Scenario: Capped reserve
- **WHEN** the reason is `active` and `price_reserve_capped_by` is `known_window_charge`
- **THEN** the detail says the reserve is limited by charging time left

#### Scenario: Not worth it
- **WHEN** the reason is `own_day_cheaper`
- **THEN** the notice says no extra reserve is held because the day looks cheaper to charge

#### Scenario: Unknown reason
- **WHEN** the reason is a value not listed above
- **THEN** the notice says no extra reserve because the price forecast is unavailable

#### Scenario: No reason available
- **WHEN** `price_reserve_reason` is absent
- **THEN** no price reserve notice is shown

#### Scenario: Active reason text
- **WHEN** the reason is `active`
- **THEN** the title is "Holding {applied} kWh extra for {weekday}" when `price_reserve_applied_kwh` is above 0.05, otherwise "{sized} kWh wanted for {weekday}, already covered by the safety buffer"
- **AND** the detail compares costs ("charging now ~{x} öre vs ~{y} öre on {weekday}") when both are known
- **AND** it adds "limited by battery size" when `price_reserve_capped_by` is `usable_capacity` or "limited by charging time left" when it is `known_window_charge`

#### Scenario: Reasons with no extra reserve
- **WHEN** the reason is `own_day_cheaper`
- **THEN** the title is "No extra reserve: {weekday} looks cheaper to charge", with the cost comparison
- **WHEN** the reason is `below_threshold`
- **THEN** the title is "No extra reserve: price gap too small to pay off", with the cost comparison
- **WHEN** the reason is `no_net_load`
- **THEN** the title is "No extra reserve: solar should cover {weekday}"
- **WHEN** the reason is `no_charge_capacity`
- **THEN** the title is "No extra reserve: no charging time left before {weekday}"

#### Scenario: Disabled or other reason
- **WHEN** the reason is `disabled`
- **THEN** the title is "Price reserve is turned off"
- **WHEN** the reason is any other (such as an unavailable forecast)
- **THEN** the title is "No extra reserve: price forecast unavailable"

#### Scenario: Weekday and highlight
- **WHEN** the weekday is rendered
- **THEN** it comes from `unseen_window_start`, or reads "the next unknown day" when missing
- **AND** the notice is highlighted when the Price zone is above 0.01 kWh and muted otherwise

### Requirement: BatteryStrategyCard displays the price outlook as a dot-matrix chart
When `priceOutlook` is available, the card SHALL show up to 7 days as a dot-matrix chart on the standard LED grid, in a frame with an aligned blueprint grid: 8 rows of square cells, one bar per day lit from the bottom and scaled from 0, with the caption "7-day price outlook", the price unit, and each day's label and `avg_spot_p50` below its bar. The scenarios define the scale, colours, reference line and widening.

#### Scenario: Bars scale from zero
- **WHEN** the dearest day is 100 and another day is 50
- **THEN** the dearest bar has 8 lit rows and the other has 4

#### Scenario: Small difference stays small
- **WHEN** two days cost 95 and 100
- **THEN** their bars differ by less than one row

#### Scenario: Partial top row
- **WHEN** a day's price gives 3.3 rows
- **THEN** 3 cells are lit in full and the 4th at half brightness
- **WHEN** a day's price gives 3.2 rows
- **THEN** only 3 cells are lit

#### Scenario: Tiny and non-positive prices
- **WHEN** a day's price is positive but below a quarter of a row
- **THEN** one half-bright cell is lit
- **WHEN** a day's price is zero or negative
- **THEN** no cell is lit and its label is still shown

#### Scenario: Equal prices
- **WHEN** all days have the same positive `avg_spot_p50`
- **THEN** all bars fill the chart

#### Scenario: Bar colour indicates price level
- **WHEN** bars are drawn
- **THEN** lit cells use the good colour for cheap, warn for normal, bad for expensive and muted for unknown

#### Scenario: Reference line
- **WHEN** `reference_avg` is present
- **THEN** a dashed line lies on a grid line at the height the scale gives that value and spans the bars
- **WHEN** `reference_avg` is null
- **THEN** no reference line is shown

#### Scenario: Wider frame
- **WHEN** the frame has room for more than 20 columns
- **THEN** the bars become wider by whole cells and the group is centred with whole empty columns on both sides

#### Scenario: Today is marked
- **WHEN** a day has `days_ahead` 0
- **THEN** the top lit cell of its bar (the bottom cell when nothing is lit) is outlined in the text colour

#### Scenario: Hover details
- **WHEN** the user hovers a bar
- **THEN** a tooltip shows that day's price and, when known, its low and high values

#### Scenario: Skeleton while loading
- **WHEN** `priceOutlook` is undefined or has zero days
- **THEN** skeleton bars and label placeholders are shown on the same grid and the area is marked busy

#### Scenario: Labels
- **WHEN** the bars are drawn
- **THEN** each bar has its two-letter day label and its `avg_spot_p50` below it, with one decimal below 10 and none above

#### Scenario: Reference line snapping
- **WHEN** `reference_avg` (the 14-day trailing average spot price) scales to 3.4 rows
- **THEN** the dashed line lies on the grid line of the third row, from the first bar's left edge to the last bar's right edge, with no text label
- **WHEN** it scales outside the chart
- **THEN** it is clamped to the first or the last row line

#### Scenario: Bar width rule
- **WHEN** the chart has 20 columns
- **THEN** each bar is 2 cells wide with 1-cell gaps
- **WHEN** it has more columns
- **THEN** the bar is the largest width w of at least 2 with gaps of max(1, floor(w / 2)) cells such that 7 bars fit

# Grid Financial Wear Display

## Purpose

UI presentation of actual electricity cost, estimated battery wear and matched-coverage DS versus grid-only bill comparisons in the Grid & Financial summary card.

## Requirements

### Requirement: Grid & Financial card shows net including battery wear
The Grid & Financial card SHALL display a secondary line beneath the headline Net figure in the KPI strip ("<amount> incl. wear") showing the net cost including battery wear, sourced from the endpoint's `net_cost_incl_wear_sek`. This secondary line SHALL be visually distinct (it "pops out") from the surrounding breakdown text so the user can read it at a glance. The headline Net figure SHALL continue to show `net_cost_sek` (real grid cash flow) and SHALL NOT change.

#### Scenario: Wear-inclusive secondary line convention
- **WHEN** the secondary wear-inclusive line is displayed
- **THEN** it SHALL follow the same sign and color convention as the headline (savings vs. cost), applied to the wear-inclusive value

#### Scenario: Secondary net-incl-wear line is shown
- **WHEN** the card renders with period data available
- **THEN** the headline shows the pure-grid Net (`net_cost_sek`)
- **AND** a distinct secondary line below shows the net including battery wear (`net_cost_incl_wear_sek`)

#### Scenario: Headline Net is unchanged by this feature
- **WHEN** battery wear is non-zero for the period
- **THEN** the headline Net value matches `net_cost_sek` exactly (wear is not folded into it)

### Requirement: Grid & Financial card shows a Battery Wear breakdown row
The ledger of the card SHALL include a "Battery Wear" row showing `battery_wear_cost_sek` for the period, presented as a cost alongside the other ledger rows (Grid Import, Fixed fees, Export Rev, Battery Charge).

#### Scenario: Battery Wear row appears in the breakdown
- **WHEN** the ledger renders for a period with battery throughput
- **THEN** a "Battery Wear" row shows the `battery_wear_cost_sek` value
- **AND** it is presented consistently with the other ledger rows

#### Scenario: Zero wear renders cleanly
- **WHEN** the period has no battery throughput
- **THEN** the "Battery Wear" row shows a zero amount, not a dash

### Requirement: Grid & Financial card breakdown uses one row per figure
The ledger of the Grid & Financial card SHALL always be visible under the chart and show one row per figure, label left and amount right with a hairline between rows, in this order: Grid Import, Fixed fees, Export Rev, Battery Charge, Battery Wear, spread over the height left in the card. Amounts SHALL use tabular numerals and SHALL NOT wrap.

#### Scenario: Rows are single column
- **WHEN** the ledger renders for a period
- **THEN** each figure is its own full-width row, label left and amount right

#### Scenario: Unknown amounts and notes
- **WHEN** a figure is unknown
- **THEN** its row shows "—"
- **AND** the Battery Charge row carries the note "incl. in import"

#### Scenario: Card fills its column
- **WHEN** the left dashboard column is taller than the card's content
- **THEN** the card grows to the column's height and the ledger absorbs the space

### Requirement: Grid & Financial card shows a cost chart for the period
Between the KPI strip and the ledger the card SHALL show one chart from `/api/energy/cost-series` in its own frame, taking the larger share of the remaining card height, with no Actual/Comparison switch. A single-day chart SHALL use hourly buckets and heading "Actual cost so far"; longer periods SHALL use daily buckets and heading "Actual cost per day". All x positions SHALL use elapsed UTC time within `grid_only_comparison.time_axis.start`/`end`, spanning the full requested local period.

#### Scenario: Chart time axis is elapsed UTC time
- **WHEN** the cost chart axis is drawn
- **THEN** single-day axes SHALL represent 24 elapsed hours normally, 23 on spring-forward days and 25 on fall-back days
- **AND** daily buckets SHALL use their actual installation-local midnight boundaries, rather than assuming every day is 86,400 seconds
- **AND** labels and readouts SHALL use `time_axis.timezone` independently of the browser timezone
- **AND** nonexistent local hours SHALL be omitted; repeated local hours SHALL have distinct x positions and UTC-offset labels
- **AND** these time-axis rules SHALL also apply to the Actual-only fallback

#### Scenario: DS and Grid-only lines
- **WHEN** `grid_only_comparison` contains valid amounts, bucket points and covered segments
- **THEN** the chart SHALL draw a solid **DS** line directly from segment boundary `cumulative_ds_cost_sek` and a dotted **Grid-only** line directly from segment boundary `cumulative_grid_only_cost_sek`
- **AND** faint import/export bars and bucket readouts SHALL use comparison bucket points covering the same eligible completed slots
- **AND** neither line SHALL use self-use simulation, stored-energy adjustments, legacy fields, or differently covered top-level actual points
- **AND** their shared vertical scale SHALL contain both lines and zero
- **AND** the DS line SHALL be green at zero/below and red above zero, with the existing dashed zero reference

#### Scenario: Shading between comparable covered stretches
- **WHEN** the DS and Grid-only lines are drawn over comparable covered stretches
- **THEN** the area between them SHALL use low-opacity design-system good/bad tones according to which bill is lower, split at crossings within each covered segment, with no shading legend entry

#### Scenario: Segments are not connected across excluded slots
- **WHEN** the chart contains excluded slots
- **THEN** each segment SHALL be drawn independently
- **AND** lines and shading SHALL NOT connect across excluded slots, including gaps inside partially covered hourly/daily buckets, or fabricate excluded contributions
- **AND** cumulative totals SHALL carry into the next segment without drawing across the gap
- **AND** the last drawn point SHALL equal its comparison summary within rounding

#### Scenario: Hover readout and Actual-only fallback
- **WHEN** the user hovers or taps a bucket
- **THEN** the readout SHALL expose the bucket's installation-local 24-hour time/date, eligible import/export costs, DS running cost and Grid-only running cost; repeated-hour readouts SHALL include the UTC offset
- **AND** without amount-bearing comparison data, the chart SHALL retain its top-level metered Actual-only fallback, bars and accounting

#### Scenario: Chart loading, empty and motion states
- **WHEN** the chart is loading, has no metered data, has reduced motion enabled, or the battery is absent
- **THEN** loading SHALL show a skeleton
- **AND** empty metered data SHALL display "No recorded slots yet for this period"
- **AND** reduced motion SHALL disable entrance animations
- **AND** existing responsive layout and design tokens SHALL be used
- **AND** battery absence SHALL NOT suppress an otherwise usable Grid-only line

#### Scenario: Today excludes an unfinished slot from comparison lines
- **WHEN** Today is selected at 14:20 and valid comparison data exists
- **THEN** the chart spans the full local day with its actual elapsed duration and both DS and Grid-only price only the same completed eligible slots
- **AND** the actual headline retains its existing accounting

#### Scenario: Longer period is daily
- **WHEN** 30d is selected
- **THEN** daily comparison buckets are shown with "Actual cost per day"

#### Scenario: Direct grid-only line
- **WHEN** comparison amounts and points exist
- **THEN** one chart shows solid DS, dotted Grid-only and eligible import/export bars
- **AND** no view switch exists

#### Scenario: Excluded stretch
- **WHEN** completed buckets contain no usable comparison slots
- **THEN** no costs are invented for those buckets and both lines and shading break across the gap

#### Scenario: Excluded slot inside a covered bucket
- **WHEN** an hourly or daily bucket has eligible slots before and after an excluded slot
- **THEN** its bar and readout contain only eligible costs
- **AND** segment geometry breaks both lines and shading at the exact excluded interval
- **AND** the later segment resumes at the cumulative totals from earlier eligible slots

#### Scenario: Fall-back hour positions
- **WHEN** the installation-local day contains both 02:00 +02:00 and 02:00 +01:00
- **THEN** the axis spans 25 elapsed hours and the repeated hours have distinct chronological x positions and offset-qualified labels/readouts

#### Scenario: Spring-forward hour positions
- **WHEN** the installation-local day skips 02:00 during spring-forward
- **THEN** the axis spans 23 elapsed hours without a fabricated 02:00 bucket or a false excluded-slot gap

#### Scenario: Browser timezone differs
- **WHEN** the browser timezone differs from the installation timezone
- **THEN** chart positions, labels, dates and readouts still describe the installation-local period for comparison and Actual-only charts

#### Scenario: Comparison crosses
- **WHEN** DS is cheaper in one covered stretch and dearer in another
- **THEN** shading changes good/bad at crossings with no shading label or legend entry

#### Scenario: Readout
- **WHEN** a covered bucket is hovered or tapped
- **THEN** the readout shows its time/date, eligible import/export costs and both running bill totals

#### Scenario: No comparison amounts
- **WHEN** comparison is no_data or unavailable
- **THEN** only the existing top-level Actual metered line and bars are shown

#### Scenario: Solar-only chart
- **WHEN** there is no battery and valid grid-only comparison points exist
- **THEN** both DS and Grid-only lines are drawn

#### Scenario: Empty data and reduced motion
- **WHEN** no metered points exist
- **THEN** the existing empty-state message is displayed
- **AND** reduced-motion preference disables chart entrance animation

#### Scenario: Net line colour follows the actual result
- **WHEN** the Actual-only fallback is shown and the final actual net is below zero
- **THEN** the actual line is green; above zero it is red

### Requirement: Cost chart marks excluded spans with their reason
For every entry of `grid_only_comparison.excluded_spans` the cost chart SHALL draw a muted band over the span, using design-system tokens only and not conveying the exclusion by colour alone. DS and Grid-only lines and shading SHALL be unchanged and SHALL NOT be connected across a span.

#### Scenario: Band over an excluded span
- **GIVEN** covered segments 00:00-08:15 and 12:15-now with 08:15-12:15 excluded
- **WHEN** the chart is drawn
- **THEN** a muted band marks 08:15-12:15 with a non-colour cue such as a hatch or edge line
- **AND** the DS line ends at 08:15 and resumes at 12:15 at the earlier accumulated total

#### Scenario: Range text uses an en dash
- **WHEN** the readout names an excluded span's time range
- **THEN** the range is written `08:15–12:15` with U+2013 and no spaces, like other ranges in the UI

#### Scenario: Older backend without spans
- **WHEN** the response has no `excluded_spans`
- **THEN** the chart renders as before without bands and without error

#### Scenario: Hover or focus inside a band
- **WHEN** a bucket overlapping an excluded span is hovered or focused
- **THEN** the readout names the reason in plain words, with the span's time range

### Requirement: Coverage text explains why slots were not compared
Where the details drawer shows "N excluded", it SHALL add a short human-readable reason note per reason group, largest first, such as "2 h not compared: EV charger not measured". Reason codes SHALL map to fixed plain-language phrases and never be shown raw. With more than two groups the note SHALL list the two largest and a count of the rest.

#### Scenario: Single reason
- **WHEN** 8 slots are excluded for `unknown_component` on `ev`
- **THEN** the card shows "2 h not compared: EV charger not measured"

#### Scenario: Several reasons
- **WHEN** slots are excluded for four different reasons
- **THEN** the two largest are named and the rest are summarised as "and 2 more reasons"

#### Scenario: No exclusions or older backend
- **WHEN** nothing is excluded or the response has no reason data
- **THEN** no reason note is shown and the existing coverage text is unchanged

### Requirement: Cost chart axis labels never overlap
The cost chart SHALL lay out its x-axis labels against the measured chart width so that no two labels overlap at any width, including on days with a repeated local hour. A label that would overlap another in its row SHALL move to the other row, or be omitted when neither row is free; the axis start, axis end and repeated-hour labels have priority over the others.

#### Scenario: Fall-back day on a narrow card
- **GIVEN** a 25 hour day with repeated `02:00` labels and a chart about 290 px wide
- **WHEN** the axis is drawn
- **THEN** the `02+2`, `02+1`, `00:00` and `05:00` labels do not overlap, and the repeated-hour labels and the axis start are shown

#### Scenario: Wide chart keeps every label
- **WHEN** the chart is wide enough for all labels
- **THEN** every label is shown

### Requirement: Cost chart bucket readout works on touch, mouse and keyboard
The cost chart bucket readout SHALL open on the first touch tap of a bucket, close when the same bucket is tapped again, and switch when another bucket is tapped. With a mouse the readout SHALL show on hover and a click SHALL NOT close it. With the keyboard, focus SHALL show it, blur SHALL hide it, and Enter or Space SHALL NOT close it. A touch that moves across the plot SHALL scrub.

#### Scenario: First touch tap opens
- **WHEN** a touch browser fires pointerenter, pointerdown, mouseenter, focus, pointerup and click for one tap on a bucket
- **THEN** that bucket's readout is shown

#### Scenario: Second touch tap closes, another bucket switches
- **WHEN** the shown bucket is tapped again
- **THEN** the readout closes
- **WHEN** a different bucket is tapped instead
- **THEN** the readout shows that bucket

#### Scenario: Mouse and keyboard
- **WHEN** a mouse hovers and clicks a bucket
- **THEN** the readout stays open until the pointer leaves the chart
- **WHEN** a bucket is focused by keyboard and Enter or Space is pressed
- **THEN** the readout stays open until blur

#### Scenario: Touch scrub
- **WHEN** a finger touches the plot and moves sideways across several buckets
- **THEN** the readout shows the bucket under the finger and closes when the finger lifts

### Requirement: Partial slots keep the line unbroken and are explained
The Grid & Financial card SHALL draw partial slots as part of the continuous cost lines. Each partial span SHALL show a note below the chart in the form "EV not measured for 26 h (Nov 9 10:00-Nov 10 12:15)", using fixed phrases per component, never raw codes. Partial spans SHALL use a hatched band style distinct from excluded spans, built on the existing exclusion-notes and hatched-band machinery, and follow `docs/design-system/AI_GUIDELINES.md`.

#### Scenario: EV partial span
- **WHEN** the response has a `partial_spans` entry for `ev` covering 105 slots
- **THEN** the chart line is unbroken across it and a note reads "EV not measured for 26 h 15 min (Nov 9 10:00-Nov 10 12:15)"

#### Scenario: Excluded spans unchanged
- **WHEN** a span is excluded
- **THEN** the line breaks and the existing "not compared" note is shown

#### Scenario: Missing partial data
- **WHEN** the response has no `partial_spans`
- **THEN** no partial note is shown and the chart renders as before

### Requirement: Grid & Financial card shows an EV pill with an EV breakdown
When an EV charger is configured (`system.has_ev_charger`) or the period has recorded EV energy, the card's footer SHALL show an "EV" pill with the EV's grid import cost (`ev_cost_sek`) that opens the details drawer at its "EV charging breakdown" section; otherwise the pill SHALL be hidden. EV cost is part of Grid Import and SHALL NOT be added to Net.

#### Scenario: EV pill with solar share
- **WHEN** the period returns `ev_cost_sek=18.4`, `ev_charging_kwh=12.0`, `ev_solar_share=0.4`
- **THEN** the pill shows the EV cost as a cost and the drawer's EV section shows 12.0 kWh and "40% solar"

#### Scenario: Charger configured, no EV energy
- **GIVEN** an EV charger is configured
- **WHEN** `ev_charging_kwh` is 0 for the period and every slot was measured
- **THEN** the pill shows a zero cost and the section shows 0.0 kWh without a solar share

#### Scenario: EV not measured
- **WHEN** `ev_charging_kwh` is 0 and EV charging was not measured for part of the period
- **THEN** the pill and the energy show "n/a" and a tooltip says EV charging was not measured for part of the period

#### Scenario: No charger configured
- **GIVEN** no EV charger is configured
- **WHEN** `ev_charging_kwh` is 0 for the period
- **THEN** the EV pill is hidden

#### Scenario: EV cost explained
- **WHEN** the user hovers the section title
- **THEN** it explains that the figure is the grid import cost of EV charging, part of Grid Import and not added to Net, and that solar energy is not given a price

#### Scenario: Solar share explained
- **WHEN** the section shows a solar share
- **THEN** hovering it explains that it is the share of EV energy from solar, for information only

#### Scenario: Headline unchanged
- **WHEN** EV cost is non-zero
- **THEN** the headline Net still equals `net_cost_sek`

#### Scenario: Section contents
- **WHEN** the EV section is shown
- **THEN** it shows the energy in kWh ("n/a" when unmeasured), the average cost per kWh, the share of the import cost and, with EV energy, the solar share

### Requirement: Grid & Financial card has a timeframe menu
The card header SHALL have a timeframe button showing the applied period, which opens a menu with Today, Yesterday, Last 7 Days, Last 30 Days and Custom Range. The menu SHALL anchor to the card header so a narrow card never clips it, and Escape or a click outside SHALL close it. Custom Range SHALL open an inline date picker and nothing SHALL be applied until Apply, with the existing date validation (valid range, no future end). The existing behaviour of each period SHALL be unchanged.

#### Scenario: Menu options
- **WHEN** the user opens the timeframe menu
- **THEN** Today, Yesterday, Last 7 Days, Last 30 Days and Custom Range are offered

#### Scenario: Selecting a period reloads the card
- **WHEN** the user selects "Last 7 Days"
- **THEN** the KPI strip, the ledger and the cost chart show the last 7 days including today, and another period's figures are never shown while the new ones load

#### Scenario: Custom range
- **WHEN** the user enters a valid range and presses Apply
- **THEN** the card shows that range
- **WHEN** the range is invalid
- **THEN** an error is shown and nothing is applied

### Requirement: Grid & Financial card summarises the saving in the KPI strip with a details drawer
The KPI strip SHALL show exactly one compact signed monetary comparison, labelled **DS vs grid**, from `grid_only_comparison.saving_sek`: positive `+X.XX` in the good token, negative `-X.XX` in the bad token, zero neutral. It SHALL NOT use "Darkstar saved you", "Darkstar cost you extra", Estimate/Verified chips, self-use figures or a remaining-battery-energy adjustment.

#### Scenario: Comparison details drawer behavior
- **WHEN** the user activates DETAILS
- **THEN** an opaque drawer slides up over the card and closes on Escape or its close button, returning focus to DETAILS

#### Scenario: Comparison details drawer content
- **WHEN** the details drawer is open
- **THEN** the explanation SHALL read "Same recorded consumption bought entirely from the grid at each slot's price, compared with actual import costs minus export income, including estimated battery wear."
- **AND** the drawer SHALL identify the whole-installation comparison, show grid-only electricity and zero wear, DS electricity and DS wear, the wear-inclusive DS total, completed-through installation-local `YYYY-MM-DD HH:mm`, and covered/total completed slot counts with exclusions
- **AND** it SHALL contain no loss calibration, assumed SoC mapping, monetary battery inventory, future-price or nested adjustment details

#### Scenario: Partial coverage suffix
- **WHEN** coverage of the period is partial
- **THEN** the KPI strip SHALL show "N% covered" with the covered share floored and capped at 99

#### Scenario: No-data results and unchanged accounting rows
- **WHEN** the comparison result is no-data or unavailable
- **THEN** it SHALL show one concise plain-language reason with no monetary comparison or legacy fallback
- **AND** the comparison SHALL be shown without a battery when relevant inputs are usable
- **AND** actual headline electricity cost, the separate wear-inclusive figure, Grid Import, the EV pill, Export Rev, informational Battery Charge and Battery Wear rows SHALL retain their accounting and design-system presentation
- **AND** Battery Charge SHALL be clearly identified as informational because its cost is already included in Grid Import, and SHALL never be deducted again

#### Scenario: Positive difference including wear
- **WHEN** grid-only cost is 40 kr, DS electricity cost is 28 kr and DS wear is 2 kr
- **THEN** the KPI shows "DS vs grid" +10.00 using the good token with the chip "SAVED 25%" and no verification chip

#### Scenario: Negative difference
- **WHEN** grid-only cost is 30 kr and DS cost is 32.1 kr
- **THEN** the KPI shows "DS vs grid" -2.10 using the bad token with the chip "COST 7% MORE"

#### Scenario: Equal comparison costs
- **WHEN** the grid-only bill and wear-inclusive DS comparison cost are equal
- **THEN** the comparison shows zero with neutral styling

#### Scenario: Partial coverage
- **WHEN** coverage is 95 of 96 slots
- **THEN** the KPI shows "98% covered" and the details show 95 covered and 1 excluded

#### Scenario: Simple details
- **WHEN** DETAILS is activated
- **THEN** the drawer explains the grid-only bill baseline and shows both costs, through-time and coverage
- **AND** Escape or the close button closes it

#### Scenario: Unavailable inputs
- **WHEN** no usable comparison amount exists
- **THEN** the short reason is shown in the KPI and the plain-language sentence in the drawer, without a signed amount or legacy fallback

#### Scenario: Separate wear remains separate
- **WHEN** recorded battery throughput increases without changing demand or measured imports/exports
- **THEN** the separate wear-inclusive figure and DS wear-inclusive comparison update
- **AND** the grid-only baseline and DS electricity amount stay unchanged

#### Scenario: Battery Charge remains informational
- **WHEN** battery charging cost is shown in the ledger
- **THEN** its tooltip says it is already included in Grid Import and is not deducted again
- **AND** the Self-Use Saved row and tooltip are absent

#### Scenario: Percent chip
- **WHEN** the saving against the grid-only bill including its wear is defined
- **THEN** a chip reads "SAVED n%" for a positive saving or "COST n% MORE" for a negative one

#### Scenario: Short reason without an amount
- **WHEN** no comparison amount exists
- **THEN** the KPI shows "NO SLOTS YET", "NO USABLE DATA", "CHART FAILED" or "NOT AVAILABLE", with the full sentence as its tooltip

### Requirement: Grid & Financial KPI strip shows net, saving and flow
The card SHALL show a KPI strip of three cells in a corner frame without a blueprint grid: Net cost (the headline `net_cost_sek` and its wear-inclusive line), DS vs grid, and Flow, with import and export in kWh above a 12-cell LED balance bar. While the period loads the strip SHALL be dimmed, and unknown values SHALL show "—".

#### Scenario: Import and export
- **WHEN** import is 9 kWh and export is 3 kWh
- **THEN** 9 of the 12 cells are import cells and 3 are export cells

#### Scenario: Only a little export
- **WHEN** import is 100 kWh and export is 0.1 kWh
- **THEN** at least one export cell is shown

#### Scenario: No flow
- **WHEN** import and export are both 0
- **THEN** no cell is lit

#### Scenario: Another period loading
- **WHEN** the user selects another period
- **THEN** the strip is dimmed until that period's figures arrive and never shows the previous period's figures as its own

#### Scenario: Balance bar rule
- **WHEN** the bar is drawn
- **THEN** import cells fill from the left and export cells from the right in proportion to import's share of import plus export

### Requirement: Grid & Financial footer shows price pills and the details button
The card footer SHALL show, left to right, a SPOT pill, an ALL-IN pill, the EV pill when it applies, and on the right a warning mark when the details contain notes (excluded or partial spans, hindsight warnings) and a DETAILS button that opens the details drawer. The pills SHALL show the period's average prices (see `cost-card-import-price-averages`) and the footer SHALL be pinned to the bottom of the card.

#### Scenario: Notes exist
- **WHEN** the period has excluded or partial spans
- **THEN** a warning mark with the tooltip "Some figures have notes, see details" is shown beside DETAILS

#### Scenario: No notes
- **WHEN** the period has no notes
- **THEN** no warning mark is shown

### Requirement: Grid & Financial details drawer
The DETAILS button SHALL open a slide-up drawer over the card ("AUDIT", the period in its heading and an "ESC / CLOSE" button) while the content behind it is inert. The drawer SHALL respect reduced motion, and the EV pill SHALL open it at the EV section.

#### Scenario: Open from the EV pill
- **WHEN** the user activates the EV pill
- **THEN** the drawer opens and shows the EV charging breakdown section

#### Scenario: Close
- **WHEN** the drawer is open and the user presses Escape
- **THEN** the drawer closes and focus returns to the control that opened it

#### Scenario: Today has no hindsight
- **WHEN** the period is Today
- **THEN** the drawer has no DS vs hindsight section

#### Scenario: Sections
- **WHEN** the drawer is open
- **THEN** it shows the average spot and all-in import prices, the EV charging breakdown when the EV pill applies, Tariff & battery (current tariff settings excluding VAT, battery wear as cycles and cost per cycle, average export price), DS vs grid-only and, for periods other than Today with scored days, DS vs hindsight with its warnings

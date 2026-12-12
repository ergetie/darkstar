# load-balancer-executor-panel Specification

## Purpose

Defines the Executor page load balancer panel: what the balancer is doing and why, LED telemetry and history per protection point, what it did to each device, and the give-way order, so interventions can be understood and the balancer tuned from real data.

## Requirements

### Requirement: Header and reason line
The panel SHALL show the title LOAD BALANCER, a state badge (OFF, STALE, RELIEVING, WATCHING HEAT or NOMINAL) derived from the real status, and a chip "updated Xs ago · tick N s". Below it a reason line SHALL summarise in plain language the balancer's reason, the worst point and phase with its heat percentage and trend, and each throttled or shed device with its reason. The line SHALL only state facts present in the status.

#### Scenario: Relieving
- **WHEN** a point is being relieved and a charger is cut from 16 to 10 A
- **THEN** the badge SHALL read RELIEVING and the reason line SHALL name the point, the phase, the charger and the cut

#### Scenario: Nominal
- **WHEN** nothing is limited and no heat is building
- **THEN** the badge SHALL read NOMINAL and the reason line SHALL say so with the worst point's headroom

#### Scenario: Stale feed
- **WHEN** the data is older than the larger of three ticks and 15 s on the server clock
- **THEN** the badge SHALL read STALE and the chip SHALL show the age

#### Scenario: Over rating without intervention
- **WHEN** the worst phase is 0.9 A over its rating and nothing is limited
- **THEN** the reason line SHALL say 0.9 A over rating instead of "Within limits"

### Requirement: Phase identity colours
The phases SHALL have fixed identity colours exposed as design tokens (`--color-phase-l1`, `-l2`, `-l3`: cyan, violet, pink, with readable light mode variants) and used for chart lines, end-of-line values, heat strip labels and tooltips. The LED telemetry's phase labels SHALL be neutral, because its colours show status. Status SHALL NOT be conveyed by line colour.

#### Scenario: Chart colours
- **WHEN** a history chart renders
- **THEN** its lines, end-of-line values and heat strip labels SHALL use the phase colours

### Requirement: Point rows
The panel SHALL show one row per protection point (up to four): the LED telemetry on the left (two fifths of the width) and, after a gap and a thin divider, a chart column (three fifths) with its own left gutter. The column header SHALL show the position (GRID FUSE, HOUSE FUSE or UNSPECIFIED), what the point carries and, with several points, a WORST marker on the point closest to its limit.

#### Scenario: Badges
- **WHEN** there are two points and House is the worst
- **THEN** only the House row's column header SHALL be marked WORST, and each point's status SHALL be the badge of its telemetry

#### Scenario: Range selector
- **WHEN** the user selects 1 h, 6 h or 24 h
- **THEN** every point chart and device lane SHALL show that range, and the selector SHALL appear once, in the first row

### Requirement: History chart
Each point row SHALL draw the history of its three phases in an SVG chart: a line per phase with the average to peak band behind it, the rating line, the ramp-up target line from the configured target margin, the heat action level from the point's safety percentage and live values at the end of the lines. Load levels SHALL be shown as zones, not status colours. Glow SHALL appear only in dark mode.

#### Scenario: Thresholds from the data
- **WHEN** the target margin is 80 % and a point's safety percentage is 70 %
- **THEN** the chart SHALL draw the target line at 80 % of the rating and label the heat strip with an action level of 70 %

#### Scenario: Zones
- **WHEN** a phase rose above the target line and later above the rating, in dark mode
- **THEN** the band between target and rating SHALL be faintly tinted, the area above the rating SHALL be tinted, and only the line segments over the rating SHALL glow

#### Scenario: No glow in light mode
- **WHEN** the same history is shown in light mode
- **THEN** the zones SHALL be tinted and no line segment SHALL glow

#### Scenario: Relief period
- **WHEN** the balancer gave relief on a point for a period, at most 6 A
- **THEN** that period SHALL be shaded and labelled with 6 A

#### Scenario: Gaps
- **WHEN** readings were missing or stale for a period
- **THEN** the lines SHALL break, the period SHALL be hatched and labelled NO DATA, and nothing SHALL be drawn as zero

### Requirement: Heat strip
Under each chart the panel SHALL draw one row per phase showing the heat over time, coloured mint, gold or coral with coral from the point's safety percentage, with the current percentage and a trend arrow (↑ heating, ↓ cooling, → holding) at the right and the label "act N%".

#### Scenario: Trend arrow
- **WHEN** a phase's heat state is cooling
- **THEN** its current percentage SHALL be followed by ↓

### Requirement: Hover crosshair
Pointing at (mouse) or touching a chart or a lane SHALL show a vertical crosshair through all charts, heat strips and device lanes at that time and a tooltip with the time, per phase the average and peak current and the heat percentage, and the values of the devices at that time. The panel SHALL stay usable by touch.

#### Scenario: Hover
- **WHEN** the pointer is over a chart
- **THEN** a crosshair SHALL be drawn at that time in every chart and lane and the tooltip SHALL show the sample nearest to it

### Requirement: Device action lanes
Below the point rows the panel SHALL show one lane per balancer device with samples, labelled with the device name and aligned to the charts' time axis and range. An EV charger lane SHALL show the stepped applied setpoint, the dashed planned target and the faint measured draw. A shed load lane SHALL show an on/off bar. The battery lane SHALL show the stepped cap against the planned grid charge. Lanes SHALL be omitted when no device has history.

#### Scenario: Cut charger
- **WHEN** the setpoint was 10 A while 16 A was planned
- **THEN** that stretch SHALL be highlighted and the lane SHALL show both lines

#### Scenario: One phase relief
- **WHEN** a charger was held to one phase on L1
- **THEN** the stretch SHALL be tagged 1P L1

#### Scenario: Fail-safe or paused charger
- **WHEN** a charger was in fail-safe or paused for a period
- **THEN** that period of its lane SHALL be hatched

#### Scenario: Shed load bar
- **WHEN** a water heater was on, then shed by the balancer, then off
- **THEN** its bar SHALL be mint, then coral, then grey

#### Scenario: No device history
- **WHEN** no balancer device has samples in the range
- **THEN** no device lanes SHALL be shown

### Requirement: Give-way strip
The bottom of the panel SHALL list the controlled devices in give-way order as chips: the battery as "grid charge cap / planned kW", a shed load as "ON or OFF · X kW (sensor, configured or worst case)", a charger as "planned→setpoint A · draws X A" with a "1P L<n>" tag, and the fail-safe when active. Cut, throttled or shed chips SHALL be highlighted. Each chip SHALL show its reason in a popover on hover, on keyboard focus and on tap.

#### Scenario: Popover on touch
- **WHEN** the user taps a chip
- **THEN** its reason SHALL open and a second tap or Esc SHALL close it

#### Scenario: Keyboard
- **WHEN** a chip receives keyboard focus
- **THEN** its reason SHALL be shown

### Requirement: Edge states
The panel SHALL handle: a stale point (unlit LED cells, muted amps, a STALE badge), load balancing disabled (one line pointing to Settings → Load Balancing, no freshness chip), a single point, four points (shorter charts), narrow screens below 640 px (telemetry stacked above the chart, chips wrapping with the cut device first) and light mode.

#### Scenario: Disabled
- **WHEN** load balancing is disabled
- **THEN** the panel SHALL show the OFF badge and one line pointing to Settings → Load Balancing

#### Scenario: Stale point
- **WHEN** a point has no fresh readings
- **THEN** its LED cells SHALL be unlit, its last amps muted and its badge SHALL read STALE, while the other points stay unaffected

#### Scenario: Mobile
- **WHEN** the viewport is narrower than 640 px
- **THEN** each row SHALL stack the telemetry above the chart

### Requirement: Dashboard card chips
The Dashboard load balancer card SHALL show the controlled devices as one wrapping row of short chips: a charger as planned→setpoint amps with a "1P L<n>" tag for 1-phase relief, a shed load as ON, OFF or SHED, the battery as its cap, and FAIL-SAFE when active, without measured draw or power source. Cut chips SHALL be filled amber, and a device running as planned SHALL have a green dot. The chips SHALL NOT be interactive; their reason SHALL be a tooltip, and the Executor page gives it in full.

#### Scenario: Short chip
- **WHEN** a charger planned at 8 A is held at 6 A on 1 phase on L2
- **THEN** its chip SHALL read "8→6 A" with the tag "1P L2" and be amber

### Requirement: LED telemetry per protection point
Each protection point SHALL be shown on the Executor page and the Dashboard as a section with its name, rating and a status badge, and one row per phase: an LED bar of at least 20 cells, a heat track below it, and the amps and heat percentage. On a 20-cell bar cells 1–14 cover 0–100 % of the rating, cell 15 marks the rating and the rest is an overload zone up to about 142 %; longer bars keep the same shares. Lit cells past the rating SHALL be red and a tick SHALL mark the ramp-up target.

#### Scenario: Small but real current
- **WHEN** a phase is just above its rating
- **THEN** at least one cell past the rating SHALL be lit

#### Scenario: Single-phase point
- **WHEN** a point only has readings for L1
- **THEN** only the L1 row SHALL be shown

### Requirement: Point badge separates overload from heat
A protection point's badge SHALL read STALE when readings are stale; `HEAT N%` in hazard style when a phase's heat reaches the point's safety percentage, with `// OVERLOAD` when also above the rating; OVER RATING in amber when above the rating with heat below that level; otherwise OK.

#### Scenario: Short overload with a cool fuse
- **WHEN** L2 is 16.9 A on a 16 A fuse with heat 12 % and a safety percentage of 80 %
- **THEN** L2 SHALL light a red cell past the rating and the badge SHALL read OVER RATING, not the hazard badge

#### Scenario: Heat at the action level
- **WHEN** a phase's heat is 85 % with a safety percentage of 80 % and no phase is above the rating
- **THEN** the badge SHALL read HEAT 85% in hazard style and that phase's heat track SHALL be in hazard style

### Requirement: Dashboard card shows the points stacked on the LED grid
The Dashboard Load Balancer card SHALL show its protection points stacked vertically, each in its own corner frame with a blueprint grid aligned to its LED rows (see `led-grid-standard`). Each phase SHALL be one line: label, an LED bar over its heat track, and the amps with the heat percentage. The footer with the device chips and the DETAILS button SHALL be pinned to the bottom of the card.

#### Scenario: Two points
- **WHEN** the balancer has a main fuse and a sub-fuse
- **THEN** each is shown in its own frame, one under the other, with L1 to L3 on one line each

#### Scenario: Wider card
- **WHEN** the card has room for 24 LEDs in a phase row
- **THEN** the bar has 24 cells and about 70 % of them form the rated zone

#### Scenario: Narrow card
- **WHEN** the point is narrower than 387 px
- **THEN** each phase uses the two-line layout

#### Scenario: Footer pinned
- **WHEN** the card is taller than its content
- **THEN** the chips and DETAILS button stay at the bottom

#### Scenario: Very narrow card
- **WHEN** the room for the bar is below 297 px
- **THEN** the bar shrinks to the largest whole-pixel pitch that fits

#### Scenario: Overload lights a cell
- **WHEN** a phase is above its rating by any amount
- **THEN** at least one overload cell is lit, however long the bar

### Requirement: Executor panel header follows the card's corner radius
The Executor page's load balancer panel SHALL inherit the radius of its card, so its header has no square corner poking out of the rounded card.

#### Scenario: Rounded card
- **WHEN** the Executor page shows the load balancer panel
- **THEN** the panel's top corners follow the card's radius

## MODIFIED Requirements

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

#### Scenario: Radar labels
- **WHEN** a history chart renders (the radar no longer exists)
- **THEN** its lines, end-of-line values and heat strip labels SHALL use the phase colours

### Requirement: Point rows
The panel SHALL show one row per protection point (up to four): the LED telemetry on the left (two fifths of the width) and, after a gap and a thin divider, a chart column (three fifths) with its own left gutter. The column header SHALL show the position (GRID FUSE, HOUSE FUSE or UNSPECIFIED), what the point carries and, with several points, a WORST marker on the point closest to its limit.

#### Scenario: Badges
- **WHEN** there are two points and House is the worst
- **THEN** only the House row's column header SHALL be marked WORST, and each point's status SHALL be the badge of its telemetry

#### Scenario: Range selector
- **WHEN** the user selects 1 h, 6 h or 24 h
- **THEN** every point chart and device lane SHALL show that range, and the selector SHALL appear once, in the first row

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

## ADDED Requirements

### Requirement: LED telemetry per protection point
Each protection point SHALL be shown on the Executor page and the Dashboard as a section with its name, rating and a status badge, and one row per phase: a 20-cell LED bar, a thin heat track below it, and the amps and heat percentage. Cells 1–14 SHALL cover 0–100 % of the rating, cell 15 SHALL mark the rating and the last cells SHALL be an overload zone up to about 142 %. Lit cells past the rating SHALL be red. A tick SHALL mark the ramp-up target.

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

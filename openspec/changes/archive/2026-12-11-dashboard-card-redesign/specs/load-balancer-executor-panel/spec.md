## ADDED Requirements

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

## MODIFIED Requirements

### Requirement: LED telemetry per protection point
Each protection point SHALL be shown on the Executor page and the Dashboard as a section with its name, rating and a status badge, and one row per phase: an LED bar of at least 20 cells, a heat track below it, and the amps and heat percentage. On a 20-cell bar cells 1–14 cover 0–100 % of the rating, cell 15 marks the rating and the rest is an overload zone up to about 142 %; longer bars keep the same shares. Lit cells past the rating SHALL be red and a tick SHALL mark the ramp-up target.

#### Scenario: Small but real current
- **WHEN** a phase is just above its rating
- **THEN** at least one cell past the rating SHALL be lit

#### Scenario: Single-phase point
- **WHEN** a point only has readings for L1
- **THEN** only the L1 row SHALL be shown

# led-grid-standard Specification

## Purpose

The app-wide LED grid: the standard cell size and pitch, when and how blueprint grids line up with the cells, and how LED bars grow with the available width, so every LED element on the dashboard shares one visual rhythm.

## Requirements

### Requirement: One LED grid for the whole app
Every LED row and every LED frame's blueprint grid SHALL use one grid of square cells: 12 px cells with a 3 px gap, a 15 px pitch. The values SHALL exist as the CSS custom properties `--led-cell`, `--led-gap` and `--led-pitch` and as constants in `lib/ledGrid.ts`, kept equal by a test.

#### Scenario: Standard pitch
- **WHEN** an LED row has room for its cells
- **THEN** its cells are 12 px wide and tall with 3 px between them

#### Scenario: Constants stay in step
- **WHEN** the CSS custom properties and the `lib/ledGrid.ts` constants differ
- **THEN** the test suite fails

#### Scenario: Narrow row
- **WHEN** a 20-cell row has less than 297 px
- **THEN** it uses the largest whole-pixel pitch for which 20 cells fit, and its cells stay square

#### Scenario: Row too narrow to be useful
- **WHEN** even the smallest pitch above the gap does not fit the cells
- **THEN** the pitch is 0 (not drawn at a fraction of a pixel)

#### Scenario: Whole pixels only
- **WHEN** a row has to shrink to fit
- **THEN** its pitch is a whole number of pixels and its cell size is the pitch minus the gap

### Requirement: Blueprint grids are off by default and only LED frames enable them
The corner-ticked frame (`CornerFrame`) SHALL draw only its hairline border and corner brackets unless the caller turns the blueprint grid on, and only frames that hold an LED row (the EV target bar, each Load Balancer protection point and the 7-day price outlook) SHALL do so. The grid tile SHALL be the LED pitch, with its lines through the middle of the gaps between cells, measured from the rendered LED row (`data-led-grid`).

#### Scenario: Frame without LEDs
- **WHEN** a frame holds text or a chart
- **THEN** it shows its border and corner brackets and no grid

#### Scenario: Frame with an LED row
- **WHEN** a frame holds an LED row on the standard pitch
- **THEN** a faint grid is drawn whose tile equals the pitch and whose lines lie in the gaps between the cells

#### Scenario: Resize
- **WHEN** the frame becomes wider or the LED row changes its pitch or length
- **THEN** the grid follows the new first two cells and stays in the gaps

#### Scenario: Skeleton keeps the grid aligned
- **WHEN** an LED chart shows its loading skeleton
- **THEN** the skeleton uses the same grid, so the frame's grid does not move when data arrives

#### Scenario: Power Flow backdrop is separate
- **WHEN** the Power Flow card draws its backdrop grid
- **THEN** that grid follows the schematic's node columns as specified in `powerflow-card` and is not governed by the LED pitch

### Requirement: LED bars grow in whole LEDs with the available width
A growing LED bar (the EV target bar, the Load Balancer phase bars and the columns of the 7-day price outlook) SHALL use as many whole LEDs at the standard pitch as fit the available width, never fewer than 20. An unmeasured width (zero, as in a test environment) SHALL give 20. Growing SHALL NOT change what the bar means: shares of the bar (the rated zone of a protection point, the percentage scale of an EV target) stay the same proportion of its length.

#### Scenario: Wide card
- **WHEN** a growing bar has room for 24 LEDs
- **THEN** it draws 24 cells

#### Scenario: Narrow card
- **WHEN** the room is less than 20 LEDs
- **THEN** the bar keeps 20 cells and shrinks to a whole-pixel pitch where the narrow-row rule applies

#### Scenario: Unmeasured width
- **WHEN** the width is not yet known
- **THEN** the bar draws 20 cells

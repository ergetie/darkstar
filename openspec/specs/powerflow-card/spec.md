# powerflow-card Specification

## Purpose

Defines the visual structure, telemetry readouts, LED capacity gauges, bus conduit routing, animated flow indicators, and theming rules for the Dashboard PowerFlow card.

## Requirements

### Requirement: PowerFlow card renders responsive telemetry modules in a 2×3 layout
The PowerFlow card SHALL arrange enabled energy nodes in two rows (top: solar, battery, grid; bottom: house, water, EV) using open-top/open-bottom C-shaped side brackets and adapt spacing, heights, and typography across wide (`≥ 600 px`), bento (`400–599 px`), and compact (`< 400 px`) container widths without truncating active metrics or labels. It SHALL omit decorative outer corner brackets and horizontal inter-module tie lines so only the node brackets and the central bus highway are drawn.

#### Scenario: Dashboard bento width with all six nodes enabled
- **WHEN** the PowerFlow card renders at a bento column width (~440–468 px) with solar, battery, grid, house, water, and EV enabled
- **THEN** all six nodes render in two aligned rows of three with clear margins between nodes
- **AND** no node title, kW reading, secondary metric (including `SoC → target%`), or status footer clips or overflows its brackets

#### Scenario: Asymmetric enabled node counts
- **WHEN** optional equipment is disabled in system configuration so the top and bottom rows have different node counts (for example 2 top and 3 bottom)
- **THEN** each row centers its enabled modules evenly within the card margins without overlapping brackets or stretching single nodes across the full width

#### Scenario: Compact mobile viewport
- **WHEN** the PowerFlow card renders below 400 px width (for example on a 390 px mobile viewport)
- **THEN** compact typography and spacing apply so all six nodes remain legible with zero horizontal overflow

### Requirement: Each node displays a 16-cell discrete LED bar backed by real telemetry
Each module SHALL render a 16-cell discrete LED bar from live telemetry. Battery SHALL map SoC (0–100%) with a partially filled boundary cell and vertical threshold marker, in a softer tone when idle (`|kW| ≤ 0.05`). Solar, grid, house, water, and EV SHALL scale active power (`> 0.05 kW`) against configured equipment ratings (with safe defaults), lighting at least one cell when active and zero when idle. Unlit cells SHALL remain visible as an empty track in both themes.

#### Scenario: Battery discharging at 52% SoC
- **WHEN** battery power is 2.9 kW (discharging) and SoC is 52%
- **THEN** the battery LED bar lights 8 full cells, partially fills the 9th cell, and places a vertical threshold marker at the fractional SoC position

#### Scenario: Battery idle at 52% SoC
- **WHEN** battery power is 0.0 kW and SoC is 52%
- **THEN** the battery LED bar still indicates the 52% charge level in a softer tone without glow or animation

#### Scenario: Active power node scales against configured capacity
- **WHEN** solar power is 5.0 kW with configured solar arrays totaling 10.0 kWp
- **THEN** the solar LED bar lights 8 of 16 cells
- **AND** when solar power is 0.1 kW (above 0.05 kW), at least 1 cell remains lit

### Requirement: Unified central bus renders Kirchhoff net-flow conduits and animated flow chevrons
The card SHALL link top and bottom nodes via a single horizontal central bus without circular junction dots. Active flows SHALL light source-colored conduits using Kirchhoff net flow per bus interval, with conduit-colored chevrons gliding from source to load and pointing in the flow direction, also at junctions. Under `prefers-reduced-motion: reduce`, chevron and breath animations SHALL pause while keeping active indicators visible.

#### Scenario: Battery discharging to House
- **WHEN** battery is discharging 2.9 kW and house load is 2.9 kW while other transfers are negligible
- **THEN** a single chamfered emerald conduit connects battery down onto the central bus, left across the bus, and down into house
- **AND** animated emerald chevrons travel along that route from battery to house

#### Scenario: Multi-destination solar surplus
- **WHEN** solar produces 5.4 kW feeding house (1.4 kW), battery charging (-2.2 kW), and grid export (-1.8 kW)
- **THEN** active solar-gold conduits and animated chevrons travel vertically from solar to house and rightwards along the central bus up into battery and grid

#### Scenario: Equal opposing horizontal sources cancel on the bus
- **WHEN** two sources on opposite sides of the bus have equal opposing horizontal demand (net horizontal bus flow < 0.01 kW)
- **THEN** no opposing horizontal conduit or horizontal chevrons are drawn across the cancelled bus segment
- **AND** direct vertical conduits and chevrons connect each active top source to its co-located bottom load

### Requirement: Module titles and status footers report truthful live state
Each module SHALL display a two-part uppercase header, bold kW value, optional secondary metric, and a status footer derived solely from live power, daily energy, SoC, and EV charger state, never fabricating unmeasured telemetry (such as phase labels or tank heat percentages). When grid power is idle (`|kW| ≤ 0.05`), the grid footer SHALL show `[ OK ] STANDBY`.

#### Scenario: Grid standby versus import and export
- **WHEN** grid power is 0.0 kW with 42.1 kWh daily import
- **THEN** the grid node shows header `GRID // UTILITY`, secondary `42.1 kWh`, and footer `[ OK ] STANDBY`
- **WHEN** grid power is -1.8 kW with 6.4 kWh daily export
- **THEN** the grid node shows header `EXPORT // GRID`, secondary `6.4 kWh`, and an exporting status with 1.8 kW

#### Scenario: EV charger click/keyboard detail popover
- **WHEN** one or more EV chargers are present and the user clicks or activates the EV module with Enter or Space
- **THEN** a detail popover opens showing per-charger plug state, name, power, SoC, and target SoC
- **AND** clicking outside or pressing Escape closes the popover

### Requirement: Theme tokens enforce AA light contrast and dark-mode-only glow
All PowerFlow colours SHALL come from CSS custom properties (`--color-pf-*` and existing theme tokens) with no hardcoded hex values in markup. Dark mode SHALL render active conduits as a crisp core with a blurred glow and a wide faint wash, a faint blurred halo behind each active node, LED glow, and an ambient radial wash spanning smoothly to the outer `<Card>` edges (behind the card header). Light mode SHALL use AA-contrast variants with all blur glows, LED halos, and ambient washes hidden.

#### Scenario: Dark mode ambient glow reaches outer card edges
- **WHEN** the PowerFlow card renders in dark mode inside the Power Flow card with active flow
- **THEN** the ambient radial wash spans the entire outer `<Card>` container behind the card header with no horizontal clipping line above the top row

#### Scenario: Light mode suppresses glow artifacts
- **WHEN** the PowerFlow card renders in light mode (`.dark` absent on `<html>`)
- **THEN** active conduits, chevrons, brackets, and LED bars render in high-contrast AA light tokens with all blur glow layers and ambient washes hidden

### Requirement: Design System showcases live PowerFlow scenarios
The `/design-system` page SHALL render live `<PowerFlowCard />` examples under its Power Flow Visualization section covering wide and bento layouts across battery discharge, sunny PV surplus, grid import with EV charging and water heating, and idle/standby states.

#### Scenario: Viewing Power Flow showcase in Design System
- **WHEN** a user opens `/design-system` and scrolls to Power Flow Visualization
- **THEN** the section renders live `<PowerFlowCard />` instances for both wide and bento widths across all four operating scenarios

### Requirement: Conduits are complete and cleanly joined
Every node shown as active (above 0.05 kW) SHALL have a drawn conduit, however small its share. Idle bus and stems SHALL be more prominent than the backdrop grid. Single corners SHALL be 45° chamfers, and a source or load reached from both sides SHALL join the bus in a plain T without gaps.

#### Scenario: Small import beside a large source
- **WHEN** grid import is 0.1 kW while the battery supplies 2.6 kW
- **THEN** the grid node is active and a conduit is drawn from it to the bus

#### Scenario: Battery feeds both sides
- **WHEN** the battery supplies the house on the left and exports to the grid on the right
- **THEN** its stem meets the bus in a plain T with straight lines to both sides

### Requirement: Right-hand values are as large as the power value
The secondary value of a node (SoC, SoC target or daily energy) SHALL use the same size and weight as its kW value, and SHALL shrink only as far as needed when both do not fit side by side. The status line SHALL use the title's size. No value SHALL be cut off from 320 px card width.

#### Scenario: State of charge
- **WHEN** the battery node shows 0.0 kW and 69%
- **THEN** both values have the same size

#### Scenario: Charging EV in a narrow node
- **WHEN** the EV node shows 11.0 kW and `44% → 80%` on a phone
- **THEN** the target text is smaller than the kW value but fully readable

### Requirement: State of charge stays readable while idle
When the battery is idle, or a connected car is not charging, the node SHALL use the idle colours except for its state of charge value, which SHALL stay in full colour and undimmed. An EV node without a connected car SHALL be dimmed like other idle nodes.

#### Scenario: Idle battery
- **WHEN** battery power is 0.0 kW and SoC is 69%
- **THEN** brackets, title, kW value and status are in idle colours and 69% is in the battery colour

#### Scenario: Connected car waiting
- **WHEN** a car is connected at 0.0 kW
- **THEN** only its plug icon and SoC are in colour

#### Scenario: No car connected
- **WHEN** no car is connected
- **THEN** the EV node is dimmed and shows "away"

### Requirement: First load shows complete power values
The system status response SHALL include the total water-heater power (`water_kw`), and for dual-meter setups the grid power as import minus export, so the card is complete before any sensor changes.

#### Scenario: Water heater already running
- **WHEN** the Dashboard is opened while the water heater draws a steady 3 kW
- **THEN** the water node shows 3.0 kW at once

#### Scenario: Dual meter
- **WHEN** import is 0 kW and export is 2 kW on separate sensors
- **THEN** the grid node shows an export of 2.0 kW

### Requirement: Power Flow card has a backdrop grid aligned to the schematic
Behind the schematic the card SHALL draw one faint grid with equally bright lines, reaching the card edges, and a brighter "+" mark on the bus line at every node column centre and midway between columns. The grid SHALL follow the node columns at every card width, so idle bus and stems lie exactly on grid lines. This grid follows the schematic's node columns and is independent of the LED grid standard.

#### Scenario: Card is resized
- **WHEN** the card width changes
- **THEN** the "+" marks stay on the bus line at the node column centres and the stems stay on grid lines

### Requirement: Power Flow card header toggles between live values and a forecast comparison
The Dashboard Power Flow card SHALL have a header with an icon tile, the title "Power Flow" and a segmented control LIVE | VS FCST, inset to line up with the schematic's modules, and the choice SHALL persist in `localStorage` (`darkstar-powerflow-forecast`). In VS FCST the solar module SHALL compare today's production with the PV forecast and the house module today's House Load with the daily base-load average. Tapping either module SHALL toggle the view.

#### Scenario: Forecast comparison
- **WHEN** VS FCST is active and solar has produced 12.0 kWh of a 20.0 kWh forecast
- **THEN** the solar module reads "12.0 of 20.0 kWh fcst · 60%" and its LED bar is 60 % lit

#### Scenario: Missing reference
- **WHEN** the daily average of the house load is unknown
- **THEN** the house module shows "—" for the average and the percentage, with no lit cells

#### Scenario: Narrow module
- **WHEN** the module is too narrow for the full wording
- **THEN** the longest wording that fits is shown, down to "A/R · P%"

#### Scenario: Toggle by tapping a module
- **WHEN** the user taps the solar module while LIVE is active
- **THEN** the card switches to VS FCST and the choice is kept after a reload

#### Scenario: Idle module in VS FCST
- **WHEN** VS FCST is active and solar produces nothing right now
- **THEN** the share bar is still drawn in the module colour and does not breathe

#### Scenario: Status line wording
- **WHEN** VS FCST is active
- **THEN** the status line reads "A of R kWh fcst · P%" (solar) or "A of R kWh avg · P%" (house), falling back to "A/R kWh · P%" and "A/R · P%" on a narrow module
- **AND** a missing value is shown as "—", never as 0, and a missing share lights no cell

#### Scenario: Solar title shows the forecast source
- **WHEN** VS FCST is active and the forecast source is known
- **THEN** the solar title shows its label, shortened to TUNED or BASELINE when it does not fit

#### Scenario: Card height
- **WHEN** the card is shown
- **THEN** it is as tall as its content (the schematic's height follows from its width) and never stretches

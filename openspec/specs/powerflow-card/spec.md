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
Each module SHALL render a 16-cell discrete LED bar from live telemetry. Battery SHALL map SoC (0–100%) with a partially filled boundary cell and vertical threshold marker, dimmed when idle (`|kW| ≤ 0.05`). Solar, grid, house, water, and EV SHALL scale active power (`> 0.05 kW`) against configured equipment ratings (with safe defaults), lighting at least one cell when active and zero when idle.

#### Scenario: Battery discharging at 52% SoC
- **WHEN** battery power is 2.9 kW (discharging) and SoC is 52%
- **THEN** the battery LED bar lights 8 full cells, partially fills the 9th cell, and places a vertical threshold marker at the fractional SoC position

#### Scenario: Battery idle at 52% SoC
- **WHEN** battery power is 0.0 kW and SoC is 52%
- **THEN** the battery LED bar still indicates the 52% charge level in a dimmed idle tone without active glow

#### Scenario: Active power node scales against configured capacity
- **WHEN** solar power is 5.0 kW with configured solar arrays totaling 10.0 kWp
- **THEN** the solar LED bar lights 8 of 16 cells
- **AND** when solar power is 0.1 kW (above 0.05 kW), at least 1 cell remains lit

### Requirement: Unified central bus renders Kirchhoff net-flow conduits and animated flow dots
The card SHALL link top and bottom nodes via a single horizontal central bus with rounded stems and no circular junction dots. Active flows SHALL light rounded source-colored conduits using Kirchhoff net flow per bus interval, with solid conduit-colored dots gliding from source to load (no hotspots or square glow clipping). Under `prefers-reduced-motion: reduce`, dot and breath animations SHALL pause while keeping active indicators visible.

#### Scenario: Battery discharging to House
- **WHEN** battery is discharging 2.9 kW and house load is 2.9 kW while other transfers are negligible
- **THEN** a single rounded emerald conduit connects battery down onto the central bus, left across the bus, and down into house
- **AND** animated solid emerald dots travel along that rounded route from battery to house

#### Scenario: Multi-destination solar surplus
- **WHEN** solar produces 5.4 kW feeding house (1.4 kW), battery charging (-2.2 kW), and grid export (-1.8 kW)
- **THEN** active solar-gold conduits and animated flow dots travel vertically from solar to house and rightwards along the central bus up into battery and grid

#### Scenario: Equal opposing horizontal sources cancel on the bus
- **WHEN** two sources on opposite sides of the bus have equal opposing horizontal demand (net horizontal bus flow < 0.08 kW)
- **THEN** no opposing horizontal conduit or horizontal flow dots are drawn across the cancelled bus segment
- **AND** direct vertical conduits and flow dots connect each active top source to its co-located bottom load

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
All PowerFlow colours SHALL come from CSS custom properties (`--color-pf-*` and existing theme tokens) with no hardcoded hex values in markup. Dark mode SHALL render circular Gaussian glow halos, LED glow, and an ambient radial wash spanning smoothly to the outer `<Card>` edges (behind any tab strip). Light mode SHALL use AA-contrast variants with all blur glows, LED halos, and ambient washes hidden.

#### Scenario: Dark mode ambient glow reaches outer card edges
- **WHEN** the PowerFlow card renders in dark mode inside `PowerFlowTabs` with active flow
- **THEN** the ambient radial wash spans the entire outer `<Card>` container behind the tab strip with no horizontal clipping line above the top row

#### Scenario: Light mode suppresses glow artifacts
- **WHEN** the PowerFlow card renders in light mode (`.dark` absent on `<html>`)
- **THEN** active conduits, flow dots, brackets, and LED bars render in high-contrast AA light tokens with all blur glow layers and ambient washes hidden

### Requirement: Design System showcases live PowerFlow scenarios
The `/design-system` page SHALL render live `<PowerFlowCard />` examples under its Power Flow Visualization section covering wide and bento layouts across battery discharge, sunny PV surplus, grid import with EV charging and water heating, and idle/standby states.

#### Scenario: Viewing Power Flow showcase in Design System
- **WHEN** a user opens `/design-system` and scrolls to Power Flow Visualization
- **THEN** the section renders live `<PowerFlowCard />` instances for both wide and bento widths across all four operating scenarios

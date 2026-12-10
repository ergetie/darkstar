## ADDED Requirements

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

## MODIFIED Requirements

### Requirement: Theme tokens enforce AA light contrast and dark-mode-only glow
All PowerFlow colours SHALL come from CSS custom properties (`--color-pf-*` and existing theme tokens) with no hardcoded hex values in markup. Dark mode SHALL render active conduits as a crisp core with a blurred glow and a wide faint wash, a faint blurred halo behind each active node, LED glow, and an ambient radial wash spanning smoothly to the outer `<Card>` edges (behind the card header). Light mode SHALL use AA-contrast variants with all blur glows, LED halos, and ambient washes hidden.

#### Scenario: Dark mode ambient glow reaches outer card edges
- **WHEN** the PowerFlow card renders in dark mode inside the Power Flow card with active flow
- **THEN** the ambient radial wash spans the entire outer `<Card>` container behind the card header with no horizontal clipping line above the top row

#### Scenario: Light mode suppresses glow artifacts
- **WHEN** the PowerFlow card renders in light mode (`.dark` absent on `<html>`)
- **THEN** active conduits, chevrons, brackets, and LED bars render in high-contrast AA light tokens with all blur glow layers and ambient washes hidden

## REMOVED Requirements

### Requirement: Flow view has a backdrop grid aligned to the schematic
**Reason**: The Load Balancer view (tab) no longer exists, so the card has a single view.

**Migration**: See "Power Flow card has a backdrop grid aligned to the schematic".

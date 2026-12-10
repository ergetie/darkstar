# Cost Card Import Price Averages

## Purpose

Show the consumption-weighted average import prices for the selected period in the Cost card.

## Requirements

### Requirement: Cost card shows weighted average import prices
The Grid & Financial card SHALL show, for the selected period, the consumption-weighted average spot price and average all-in import price of imported energy, from `avg_import_spot_sek_kwh` and `avg_import_price_sek_kwh` of `/api/energy/range`, formatted per kWh with two decimals, as a SPOT pill and an ALL-IN pill in its footer. They SHALL NOT be added to Net and SHALL use design-system tokens only.

#### Scenario: Both averages displayed
- **WHEN** the range response has `avg_import_spot_sek_kwh` 0.4321 and `avg_import_price_sek_kwh` 1.2345
- **THEN** the SPOT pill shows 0.43 and the ALL-IN pill shows 1.23

#### Scenario: Null shows empty state
- **WHEN** a value is `null` or absent
- **THEN** its pill stays visible and shows a dash instead of a number
- **AND** no `NaN`, `0.00` or `null` text is rendered

#### Scenario: Explanatory tooltips
- **WHEN** the user hovers a pill
- **THEN** the tooltip states the spot row has no fees, tax or VAT, and the all-in row includes grid fees, tax and VAT but not fixed fees

#### Scenario: Period change
- **WHEN** the selected period changes
- **THEN** the pills show the values for the new period

#### Scenario: Details drawer tiles
- **WHEN** the details drawer is open
- **THEN** the tiles "Avg spot (imp)" and "Avg all-in (imp)" show the same values with the price unit

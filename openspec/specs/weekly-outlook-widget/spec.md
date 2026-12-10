# weekly-outlook-widget Specification

## Purpose

How the 7-day price outlook reaches the dashboard: the Dashboard loads it with its deferred data and the Battery & Strategy card shows it, always visible, as the dot-matrix chart defined in `battery-strategy-card`.

## Requirements

### Requirement: Dashboard fetches the price outlook and passes it to the Battery & Strategy card
`Dashboard.tsx` SHALL fetch `GET /api/price-forecast/outlook` as part of its deferred data load and pass the result to `BatteryStrategyCard` as `priceOutlook`. A failed fetch SHALL leave the previous outlook in place and SHALL NOT block the rest of the dashboard.

#### Scenario: Outlook loaded with the deferred data
- **WHEN** the Dashboard loads its deferred data
- **THEN** it requests the price outlook together with the other deferred data and passes the response to the Battery & Strategy card

#### Scenario: Outlook request fails
- **WHEN** the outlook request fails while the other deferred requests succeed
- **THEN** the rest of the dashboard updates and the card keeps the outlook it had (or its loading state)

### Requirement: The outlook is part of the Battery & Strategy card, with no toggle
The outlook SHALL be shown inside the Battery & Strategy card below the battery stack, always visible, with no view toggle and no separate dashboard card. Its chart, scale, colours, reference line and widening are specified in `battery-strategy-card`.

#### Scenario: Forecast data available
- **WHEN** the outlook has days
- **THEN** the Battery & Strategy card shows the dot-matrix outlook without any click or toggle

#### Scenario: No separate card
- **WHEN** the dashboard is rendered
- **THEN** there is no separate weekly outlook card or tab

### Requirement: Day tooltip shows price detail
Each day of the outlook SHALL show its price detail on hover or keyboard focus: the day's average price (p50) and, when known, its P10, P90, lowest-hour and highest-hour prices, formatted in the configured currency.

#### Scenario: Hover reveals detail
- **WHEN** a user hovers over or focuses a day bar
- **THEN** a tooltip shows the day label with its p50 price and, when present, the P10, P90, lowest-hour and highest-hour prices

#### Scenario: Missing percentiles
- **WHEN** a day has no `avg_spot_p10` or `avg_spot_p90`
- **THEN** those lines are left out of the tooltip

## MODIFIED Requirements

### Requirement: Bento grid uses three columns with Battery & Strategy spanning two rows
The bento grid SHALL use three columns on large screens, the two outer columns equally wide and the middle column wider (0.85 : 1.3 : 0.85). The cell layout SHALL be:
- Column 1, Rows 1–2: `GridDomain` (from CommandDomains), spanning both rows (`lg:row-span-2`)
- Column 2, Row 1: `PowerFlowCard`
- Column 2, Row 2: `ResourcesDomain` (from CommandDomains)
- Column 3, Rows 1–2: `BatteryStrategyCard` (`lg:row-span-2`)

The dashboard SHALL NOT include a Smart Advisor card.

#### Scenario: GridDomain and BatteryStrategyCard span two rows on large screens
- **WHEN** a user views the dashboard on a large screen
- **THEN** GridDomain occupies the full height of the bento grid in column 1 and BatteryStrategyCard the full height in column 3

#### Scenario: Middle column is the widest
- **WHEN** a user views the dashboard on a large screen
- **THEN** the power-flow column is wider than the two outer columns, which are equally wide

#### Scenario: Bento cells collapse to single column on mobile
- **WHEN** a user views the dashboard on a small screen
- **THEN** the four bento cards stack vertically: GridDomain, PowerFlowCard, BatteryStrategyCard, ResourcesDomain

#### Scenario: No Smart Advisor on the dashboard
- **WHEN** a user views the dashboard
- **THEN** no Smart Advisor card is shown and no advice request is made by the page

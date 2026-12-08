## ADDED Requirements

### Requirement: In-progress slot credits only its remaining time toward the daily minimum
The solver SHALL count the in-progress slot 0 toward the per-device daily minimum for the time it is planned over (its remaining time), so planned heating credits no more energy than it delivers.

#### Scenario: Partial slot 0 credits only its remaining time
- **GIVEN** the in-progress slot 0 has 3 minutes left, a 3 kW heater, an unmet daily minimum, and a cheap night window that can cover the minimum
- **WHEN** the solver plans the water heater
- **THEN** heating in slot 0 SHALL count 0.15 kWh toward the minimum, not a full-slot 0.75 kWh
- **AND** no heating SHALL be planned in any slot priced above the cheap night window

#### Scenario: Boundary plan unchanged
- **GIVEN** no remaining time is set for slot 0 (plan starts on a slot boundary)
- **WHEN** the solver plans the water heater
- **THEN** slot 0 SHALL count its full slot length toward the daily minimum

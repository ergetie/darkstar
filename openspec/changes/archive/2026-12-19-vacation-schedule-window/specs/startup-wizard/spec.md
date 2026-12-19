# Spec Delta

## MODIFIED Requirements

### Requirement: Water heater and EV steps
The Water heater step SHALL collect name, control entity, power sensor, power_kw and type, plus an optional vacation switch (`input_sensors.vacation_mode`, `input_boolean` or `switch` entities). The EV step SHALL collect charger name and type, control entities, car SoC and plug sensors, battery capacity, and rated power (binary) or min/max current and phases (current type). Entries SHALL pass backend save validation before continuing.

#### Scenario: Current-type EV without current entity
- **WHEN** type is current and no current entity is selected
- **THEN** the save validation error is shown inline and Next is blocked

#### Scenario: Optional vacation switch
- **WHEN** the user leaves the vacation switch empty and continues
- **THEN** the step saves without error and vacation can still be scheduled from the command bar

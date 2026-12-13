## ADDED Requirements

### Requirement: Water heating blocks battery discharge in the plan
The solver SHALL set battery discharge to zero in every slot where any water heater has `water_heat` or `water_boost` equal to 1. The constraint SHALL reuse the existing per-heater binaries and SHALL NOT add binary variables. It SHALL apply whether or not an EV charger is configured.

#### Scenario: Heating slot has no discharge
- **WHEN** a heater is planned to heat in slot t and discharging would otherwise be cheaper
- **THEN** planned battery discharge in slot t SHALL be zero

#### Scenario: Boost slot has no discharge
- **WHEN** a heater boosts on excess PV in slot t
- **THEN** planned battery discharge in slot t SHALL be zero

#### Scenario: No heating allows normal discharge
- **WHEN** no heater heats in slot t
- **THEN** discharge in slot t SHALL be bounded only by its normal limits

### Requirement: Water and EV energy share the grid-and-PV source limit
In every slot, the sum of water heating energy (normal and boost) and planned EV charging energy SHALL NOT exceed grid import plus PV in that slot. Existing per-charger EV limits SHALL remain.

#### Scenario: Water and EV heat in the same slot
- **WHEN** a heater and an EV charger both run in slot t
- **THEN** water energy plus EV energy in slot t SHALL NOT exceed grid import plus PV in slot t

#### Scenario: Water heats while an assumed-plugged EV charges
- **WHEN** a heater heats and an assumed-plugged charger is planned in slot t
- **THEN** the combined limit SHALL hold and discharge SHALL be zero in slot t

### Requirement: Executor blocks battery discharge for planned water heating
When the current slot plans any heater above 0.1 kW (normal or boost), the executor SHALL block battery discharge in the same way as EV source isolation: idle mode, the plan's `soc_target`, PV charging still possible, and a planned grid charge still honored. The block SHALL apply even when the slot already has zero planned discharge.

#### Scenario: Planned heating in a PV-charge slot
- **WHEN** the slot plans heating and PV battery charge, with zero planned discharge
- **THEN** the executor SHALL use idle mode, not self-consumption

#### Scenario: Planned heating with the battery at its floor
- **WHEN** the slot plans heating and live SoC is at or below `soc_target`
- **THEN** the executor SHALL stay idle and SHALL NOT write a lower `soc_target`

### Requirement: Executor blocks battery discharge for detected water heating
The executor SHALL block battery discharge when the summed power of the enabled heaters, read from their configured power sensors, is above 0.1 kW, even when no heating is planned. Readings below a heater's idle power threshold count as zero. When a heater sensor reading is unavailable, that heater SHALL count as not heating, and planned heating SHALL still block.

#### Scenario: Unplanned heating detected
- **WHEN** no heating is planned and a heater draws 2 kW
- **THEN** battery discharge SHALL be blocked until the draw falls to 0.1 kW or less

#### Scenario: Power sensor unavailable
- **WHEN** a heater's power sensor is unavailable and no heating is planned
- **THEN** that heater SHALL NOT trigger the block
- **AND** discharge SHALL NOT be blocked solely because of the missing reading

### Requirement: Water and EV isolation compose
When both EV and water isolation conditions hold, the executor SHALL block discharge once, SHALL name both causes in the tick reason, and SHALL NOT let either cause clear the other. Only discharge SHALL change; all other plan fields SHALL reach the controller.

#### Scenario: EV charging and water heating together
- **WHEN** an EV charges and a heater heats in the same tick
- **THEN** discharge SHALL be blocked and the tick reason SHALL name EV and water

#### Scenario: EV stops while water continues
- **WHEN** EV charging ends and the heater still heats
- **THEN** discharge SHALL remain blocked with a water-only reason

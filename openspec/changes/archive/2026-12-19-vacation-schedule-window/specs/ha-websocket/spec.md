# Spec Delta

## ADDED Requirements

### Requirement: Vacation entity change requests a replan
When the entity mapped to `input_sensors.vacation_mode` changes between on and off, the client SHALL still emit `ha_entity_change` and SHALL request an immediate replan. The first value seen after startup or reconnect SHALL be stored without a replan, and repeated identical states SHALL NOT replan.

#### Scenario: Toggle on
- **WHEN** the vacation entity changes from off to on
- **THEN** the event is emitted and one replan is requested

#### Scenario: Reconnect with unchanged state
- **WHEN** the socket reconnects and the entity state is unchanged
- **THEN** no replan is requested

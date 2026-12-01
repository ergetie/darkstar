# Spec Delta

## ADDED Requirements

### Requirement: No logging of unmonitored entities
The HA WebSocket client SHALL NOT write the entity id or state of an entity that Darkstar does not monitor to the log, at any log level.

#### Scenario: Unmonitored entity changes state
- **WHEN** HA sends a `state_changed` event for `device_tracker.phone` and that entity is not monitored
- **THEN** no log record contains `device_tracker.phone` or its state
- **AND** no state handler is invoked

#### Scenario: Monitored entity changes state
- **WHEN** HA sends a `state_changed` event for a monitored entity
- **THEN** the state change is handled as before

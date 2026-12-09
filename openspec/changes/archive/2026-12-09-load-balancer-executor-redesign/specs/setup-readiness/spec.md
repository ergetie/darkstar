# Spec Delta

## ADDED Requirements

### Requirement: Protection point sensor checks
When `load_balancing.enabled` is true, readiness SHALL check the L1, L2 and L3 sensor of every protection point and report one check per sensor, group `load_balancing`, with a message that starts with the point name and L1/L2/L3. A sensor SHALL fail when not selected, missing in Home Assistant, unavailable or non-numeric, or reporting a unit that is not A, W or kW (a unit chosen in `sensor_unit_overrides` counts); it SHALL warn when Home Assistant reports no unit and none is chosen (with the set-unit action), and when its last report is older than `load_balancing.sensor_stale_after_s`; otherwise it SHALL pass. When load balancing is on with no point the check `load_balancing` SHALL fail; when it is off that check SHALL be `skipped`.

#### Scenario: Missing sensor named by point
- **WHEN** the house point has no L2 sensor selected
- **THEN** a check with status `fail` and a message starting "House L2" is returned and `ready` is `false`

#### Scenario: Stale sensor
- **WHEN** a point sensor last reported 95 s ago and the stale limit is 30 s
- **THEN** its check is `warn` and states the age and the limit

#### Scenario: Unitless sensor
- **WHEN** a point sensor has a numeric state and no unit
- **THEN** its check is `warn` with action `set_sensor_unit`, and it passes once W or kW is chosen

#### Scenario: Load balancing off
- **WHEN** `load_balancing.enabled` is false
- **THEN** no point sensor check is returned and `load_balancing` is `skipped`

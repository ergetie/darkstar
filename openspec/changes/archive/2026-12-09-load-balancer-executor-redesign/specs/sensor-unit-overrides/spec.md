# Spec Delta

## ADDED Requirements

### Requirement: Protection point phase sensors take a unit choice
The power sensor registry SHALL cover `load_balancing.protection_points[*].phase_sensors.l1`, `.l2` and `.l3` while `load_balancing.enabled` is true. A point phase sensor with a numeric state and no unit reported by Home Assistant SHALL be listed in `unit_needed` so the user can choose W or kW. A reported unit SHALL win; a chosen unit SHALL be used only when none is reported, both by the balancer's reading (W or kW converted to amps with the grid voltage) and by the save validation of unrecognised units. Without a chosen unit such a sensor SHALL stay unrecognised (skipped by the balancer, rejected on save).

#### Scenario: Chosen unit used
- **WHEN** a point sensor reports no unit, 2300, and the choice is W at 230 V
- **THEN** the balancer reads 10 A for that phase

#### Scenario: Reported unit wins
- **WHEN** Home Assistant reports W and the choice is kW
- **THEN** the value is read as W

#### Scenario: Save validation
- **WHEN** a unitless point sensor has a chosen unit
- **THEN** saving no longer fails with "unrecognized unit"

#### Scenario: Listed
- **WHEN** a unitless point sensor is configured and load balancing is on
- **THEN** it appears in `unit_needed` with its concrete settings path

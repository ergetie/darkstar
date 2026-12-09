# Spec Delta

## ADDED Requirements

### Requirement: Planner respects the house protection point
The planner's per-phase grid limit SHALL remain `system.grid.main_fuse_a` times nominal voltage, which is also the rating of the `grid` point, with no minimum of several settings, and `system.grid.max_power_kw` SHALL remain the total import cap unchanged. A `house` point SHALL add a per-phase limit on modelled house load at its rating times nominal voltage. Limits apply only where per-phase limits are already modelled; no whole-house cap SHALL be added.

#### Scenario: Scope of the house limit
- **WHEN** the planner applies the house limit
- **THEN** it SHALL apply only on lines of phase-limited chargers and water heaters, with the existing even spread of base load, device share corrections, forced-on heater slack and benchmark exemption
- **AND** house load SHALL be load, water heater, EV, custom and EV surplus loads, with battery charge excluded
- **AND** no per-phase planning SHALL be added for 3-phase devices or unbalanced base load

#### Scenario: Grid limit and import cap unchanged
- **WHEN** points are configured
- **THEN** the planner's per-phase grid limit SHALL equal `system.grid.main_fuse_a` times nominal voltage and the total import cap SHALL equal that of today

#### Scenario: No house point
- **WHEN** no `house` point exists, or load balancing is disabled
- **THEN** the planner limits SHALL equal those of today

#### Scenario: House limit on a phase-limited heater
- **WHEN** a house point of 20 A exists and a 1-phase water heater is planned on L2 during a slot with house load near the limit
- **THEN** the plan SHALL keep house load on that line at or below 20 A times nominal voltage, shedding the heater before exceeding it

#### Scenario: Battery charging is not house load
- **WHEN** the battery grid-charges in a slot
- **THEN** the charge SHALL count toward the grid limit and SHALL NOT count toward the house limit

#### Scenario: House load counts whatever supplies it
- **WHEN** the house limit is evaluated in a slot where PV or the battery supplies part of the house
- **THEN** that part SHALL still count toward the house limit, and no rule about battery discharge feeding the EV or water heater SHALL be introduced by this requirement

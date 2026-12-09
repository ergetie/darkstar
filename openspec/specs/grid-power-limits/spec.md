# Capability: Grid Power Limits

## Purpose

Provides UI configuration for grid fuse hard limit (`system.grid.max_power_kw`), ensuring the planner never schedules power imports that exceed the physical grid connection capacity.

## Requirements

### Requirement: Grid Max Power Configuration UI

The system SHALL expose `system.grid.max_power_kw` in the Settings UI System tab, allowing users to configure their grid fuse hard limit.

#### Scenario: User configures grid max power
- **WHEN** user navigates to Settings > System tab
- **THEN** a "Grid Max Power (kW)" field is visible with helper text "HARD limit from your grid fuse. The planner will never exceed this."
- **AND** the field saves to `system.grid.max_power_kw` in config.yaml

#### Scenario: Planner respects grid max power limit
- **WHEN** planner generates a schedule
- **THEN** scheduled grid import SHALL NOT exceed `system.grid.max_power_kw`
- **AND** `max_import_power_kw` in KeplerConfig is set to this value

### Requirement: PV Dump Threshold Field Visible

The system SHALL display `executor.override.excess_pv_threshold_kw` in the Settings Water tab when both solar and water heater are enabled.

#### Scenario: PV dump threshold visible when conditions met
- **WHEN** user has `system.has_solar = true` AND `system.has_water_heater = true`
- **AND** user navigates to Settings > Water tab > Temperatures section
- **THEN** "PV Dump Threshold (kW)" field is visible
- **AND** helper text explains "Surplus PV power required to trigger water heating"

#### Scenario: PV dump threshold hidden when conditions not met
- **WHEN** user has `system.has_solar = false` OR `system.has_water_heater = false`
- **THEN** "PV Dump Threshold (kW)" field is NOT visible

### Requirement: Planner bounds EV phase load by the main fuse

When `system.grid.main_fuse_a` is set and positive, the planner SHALL constrain every slot in which a phase-limited charger can draw, so that the load on each grid phase carrying a plugged-in `type: current` EV charger with fewer than 3 configured `phases` does not exceed `main_fuse_a x system.grid.nominal_voltage_v` (the full fuse rating). The limit SHALL NOT depend on `load_balancing.target_margin_percent` or `load_balancing.protected_fuse_a`, which only govern the runtime load balancer.

#### Scenario: Single-phase EV does not stack with battery grid charging
- **GIVEN** a 1-phase EV charger on L1 (max 16 A), `main_fuse_a` 20, 230 V, and a cheap-price window where battery grid charging and EV charging are both attractive
- **WHEN** the planner solves the window
- **THEN** in every slot where the EV can draw, EV kW + (net grid import kW - EV kW) / 3 SHALL be at most 4.6 kW

#### Scenario: Limit ignores the load balancer target margin
- **GIVEN** `main_fuse_a` 16, 230 V, and `load_balancing.target_margin_percent` set to 85 (or any other value)
- **WHEN** the per-phase planner limit is resolved
- **THEN** it SHALL be 3.68 kW per phase, and an unset or invalid `main_fuse_a` SHALL still leave the limit off

#### Scenario: Single-phase water heater runs from grid without battery detour
- **GIVEN** a 3 kW water heater on L2, `main_fuse_a` 16, 230 V, about 1.6 kW base load, flat prices, and the battery at minimum SoC
- **WHEN** the planner solves the heater window
- **THEN** the heater SHALL run from grid import, with no battery discharge into it and no grid pre-charge made only to cover it

### Requirement: EV phase constraint load model and scope of slots

The planner SHALL treat the EV's power as spread evenly over its configured phases, and non-EV load (battery grid charge, water heating, house load) as spread evenly over the three phases and otherwise governed by the existing total grid cap. The constraint SHALL apply only to slots where such a charger can draw (plugged in and available), and SHALL be in addition to `system.grid.max_power_kw`.

#### Scenario: Constraint never makes the plan infeasible
- **WHEN** house load alone in a slot exceeds the limit
- **THEN** the solver SHALL still return a plan, reducing EV charging first and using the existing load-shedding slack for any remainder, as it does for `max_power_kw`

### Requirement: EV phase constraint exclusions

The EV phase constraint SHALL NOT apply to 3-phase chargers, `type: binary` chargers, or when `main_fuse_a` is unset.

#### Scenario: Three-phase EV unchanged
- **WHEN** the EV charger is configured with phases `[1, 2, 3]`
- **THEN** the plan SHALL be identical to the plan without the constraint

#### Scenario: Fuse unset
- **WHEN** `system.grid.main_fuse_a` is not set
- **THEN** the plan SHALL be identical to the plan without the constraint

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

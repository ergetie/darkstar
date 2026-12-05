## MODIFIED Requirements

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

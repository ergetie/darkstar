# Spec Delta

## MODIFIED Requirements

### Requirement: Conditional step flow
The wizard SHALL present the steps Connect, My system, Location & pricing, Inverter, Core sensors, Solar, Battery, Water heater, EV, Fuse protection, Review & readiness, omitting Solar, Battery, Water heater and EV when the corresponding `has_*` flag is false. Progress indication SHALL count only applicable steps. Fuse protection SHALL always apply.

#### Scenario: No EV, no water heater
- **WHEN** the user disables water heater and EV in My system
- **THEN** the Water heater and EV steps are not shown and progress counts 9 steps

#### Scenario: All features
- **WHEN** every feature is enabled
- **THEN** progress counts 11 steps and Fuse protection is step 10, before Review & readiness

## ADDED Requirements

### Requirement: Fuse protection step
The Fuse protection step SHALL explain what fuse protection does and offer a toggle bound to `load_balancing.enabled`. With the toggle off, the step SHALL hide every fuse section and show one line stating that Darkstar still keeps the plan under the main fuse and the maximum grid import but cannot react to live house load. With it on, the step SHALL show the grid fuse section and the additional fuse sections, all editing `load_balancing.protection_points` in the same shape the Settings editor writes, with at most 4 points.

The grid fuse section SHALL show the rating read-only from `system.grid.main_fuse_a` ("rating from My system"), L1, L2 and L3 entity pickers (labels in the phase colours, with live value and suggestions), the import sign and the fuse type. The grid fuse is the point with position `grid`; when there is none, the point with id `main` that the boot migration creates is used as it is (its own rating is shown and its position is kept); when neither exists the step creates `main` with position `grid`. Each additional fuse section SHALL have name, rating, position, L1 to L3 pickers, a note that power sensors (W/kW) are converted to amps with the grid voltage, device toggles and a Remove action. An "Add another fuse (up to 4)" action SHALL add a point until the limit and a note SHALL state that L1, L2 and L3 must be the same physical phases on every fuse and that margin, ramp-up and give-way order are in Settings.

"Devices behind this fuse" toggles SHALL list the enabled EV chargers, water heaters and battery grid charging configured in earlier steps and SHALL write the point's `not_carried` (keys `charger:<id>`, `shed:<id>`, `battery`); a ticked device is carried.

#### Scenario: Toggle off
- **WHEN** `load_balancing.enabled` is false
- **THEN** only the explanation, the toggle and the one-line consequence are shown and Next is allowed

#### Scenario: Grid fuse rating
- **WHEN** the grid section is shown for a point with position `grid`
- **THEN** the rating is the `system.grid.main_fuse_a` value and cannot be edited there

#### Scenario: Migrated point
- **WHEN** the config holds the migrated point `main` with position `unspecified` and no grid point
- **THEN** that point is the grid fuse section, its sensors are shown and its position and rating are not changed

#### Scenario: Device not carried
- **WHEN** the user unticks a water heater for the house fuse
- **THEN** its `shed:<id>` key is in that point's `not_carried`

#### Scenario: Validation
- **WHEN** load balancing is on and a point lacks an L1, L2 or L3 sensor, or an additional fuse has no valid rating or name
- **THEN** Next is disabled with the problem named by fuse

#### Scenario: Resume and review
- **WHEN** the step is completed
- **THEN** `load_balancing.enabled` and `load_balancing.protection_points` are saved with the step and listed in the final review's changed values

### Requirement: Fuse protection step fills the give-way order
When load balancing is on, the Fuse protection step SHALL append to `load_balancing.give_way_order` every EV charger, water heater and battery grid charging (when the system has a battery) that is configured in earlier steps, carried by at least one fuse and not yet in the list, in the order battery grid charging, water heaters (shed), binary EV chargers (shed), current-type EV chargers, each group in configuration order. Entries SHALL have the shape the Settings give-way editor writes, including a `load_balancing.loads` entry for each shed device that has none. Entries and loads the user already has SHALL be kept unchanged and in their position; the step SHALL NOT remove or reorder anything. A device unticked on every fuse SHALL NOT be added. The step SHALL show one line with the resulting order, turned down first to last, and a pointer to reorder it in Settings → Load Balancing. Changes SHALL be saved with the step and listed in the final review's changed values.

#### Scenario: Wizard-only setup
- **WHEN** load balancing is on, one `type: current` charger and one water heater are configured and carried, and the order is empty
- **THEN** the order is the battery when the system has one, then the water heater as a shed entry with a `loads` entry for the heater, then the charger, and the step shows that order

#### Scenario: Existing order is preserved
- **WHEN** the order already lists the water heater first and the charger is missing
- **THEN** the charger is appended after the existing entries and the heater keeps its position

#### Scenario: Device on no fuse
- **WHEN** a water heater is unticked on every fuse
- **THEN** it is not added to the order or to `loads`

#### Scenario: Load balancing off
- **WHEN** `load_balancing.enabled` is false
- **THEN** the order and loads are left untouched and no order line is shown

### Requirement: Readiness review lists fuse sensor checks
The Review & readiness step SHALL show the protection point sensor checks like the other checks, each fix link leading to the Fuse protection step.

#### Scenario: Fix link
- **WHEN** a fuse sensor check fails and the user clicks Fix
- **THEN** the wizard navigates to the Fuse protection step

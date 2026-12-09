# Spec Delta

## ADDED Requirements

### Requirement: Balancer reasons name the point
When more than one protection point is configured, every balancer reason that names a phase (stale sensors, urgent fuse relief, holding for relief, 1-phase relief, overload at the floor, shed) SHALL name the point with the phase, for example "Grid L2", and SHALL only name points of the device's scope that are affected. With one point the wording SHALL be unchanged. Status and notifications carry these reasons unchanged.

#### Scenario: Several points
- **WHEN** the house point is overloaded on L2 and a charger at its floor must pause
- **THEN** the reason reads "Overload on House L2 at the 6A floor — pausing"

#### Scenario: One point
- **WHEN** only one point exists
- **THEN** the reasons use the previous wording without a point name

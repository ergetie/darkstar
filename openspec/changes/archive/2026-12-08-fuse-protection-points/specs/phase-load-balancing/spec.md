# Spec Delta

## ADDED Requirements

### Requirement: Balancing evaluates every protection point
All requirements of this capability that refer to the protected fuse, `main_fuse_a`, per-phase readings, headroom, the reduction trigger, the room gate, the pending ledger, the fresh-sample rule and the stale fail-safe SHALL apply per protection point, using that point's rating, sensors and sign, as defined by `protection-points`. With a single point (including the migrated legacy point) behaviour SHALL be identical to before.

#### Scenario: Single point is unchanged
- **WHEN** only one point is configured
- **THEN** headroom, reductions, increases, pacing and the stale fail-safe SHALL behave exactly as specified for the single protected fuse

#### Scenario: Headroom per point
- **WHEN** the grid point (16 A) reads L1 = 10 A and the house point (20 A) reads L1 = 20 A
- **THEN** headroom SHALL be 6 A on the grid point and 0 A on the house point, and the binding headroom for a 3-phase EV charger carried by both SHALL be the minimum of both

#### Scenario: Supply split between battery and grid
- **WHEN** the battery supplies 10 A and the grid 10 A to the house, with a 16 A grid point and a 20 A house point
- **THEN** no load SHALL be reduced, because neither point is above its rating

### Requirement: Give-way respects the carries list
The give-way ladder SHALL ask an entry to give way only for points that carry it (see `protection-points` "Carries list decides which devices pass a point"). Battery grid-charge cuts SHALL be driven only by points that carry the battery. An entry that is not carried by the point calling for relief SHALL NOT be counted as exhausted and SHALL NOT hold entries below it.

#### Scenario: Battery above a charger, house overload, battery unticked on the house point
- **WHEN** the battery is listed above a charger and only the house point needs relief
- **THEN** the charger SHALL give way in that tick and the battery cap SHALL stay unchanged

#### Scenario: Battery above a charger, grid overload
- **WHEN** the battery is listed above a charger, carried by the grid point, and the grid point needs relief
- **THEN** the battery SHALL give way first, per the give-way order

# Spec Delta

## ADDED Requirements

### Requirement: One heat model per protection point
Each protection point SHALL have its own fuse heat model instance with its own curve, safety percentage, rating and per-phase heat, behaving as specified in this capability for the single protected fuse. Heat SHALL be measured against the point's `rating_a`.

#### Scenario: Everything else applies per point
- **WHEN** a point evaluates heat
- **THEN** its cooling, gap handling, heat floor, immediate-cut rule, curve-change reset, persistence and increase-allowed condition SHALL follow this capability using that point's own values
- **AND** the safety default SHALL come from the point's own preset

#### Scenario: Independent curves
- **WHEN** the grid point uses Typ C and the house point uses Diazed gG
- **THEN** each SHALL use its own anchors, tau and safety default (80 and 65)

#### Scenario: Independent heat
- **WHEN** the grid point's L1 builds heat while the house point's L1 is cold
- **THEN** only the grid point's heat SHALL rise and only the grid point SHALL call for relief

#### Scenario: Curve change resets one point
- **WHEN** a point's preset, rating or custom points change at runtime
- **THEN** only that point's heat SHALL reset

#### Scenario: Grid subscription treated as a fuse
- **WHEN** the grid point is configured at 16 A with the Typ C curve
- **THEN** a brief overload SHALL be tolerated per the curve exactly as for a 16 A fuse, and only sustained or large overload SHALL cause relief

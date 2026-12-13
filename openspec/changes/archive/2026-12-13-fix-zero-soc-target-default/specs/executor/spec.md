## ADDED Requirements

### Requirement: Slot parsing preserves a planned SoC of 0%
The executor SHALL read `soc_target_percent` (falling back to `soc_target`) and `projected_soc_percent` (falling back to `soc_projected`) from a plan slot without treating 0 as missing. The default of 50 SHALL apply only when the value is absent, `None` or not parseable as a number.

#### Scenario: Zero SoC target is preserved
- **WHEN** a plan slot has `soc_target_percent` of 0
- **THEN** the parsed slot plan has `soc_target` 0

#### Scenario: Zero projected SoC is preserved
- **WHEN** a plan slot has `projected_soc_percent` of 0
- **THEN** the parsed slot plan has `soc_projected` 0

#### Scenario: Missing values fall back to the default
- **WHEN** a plan slot has no SoC target or projected SoC fields, or they are `None`
- **THEN** the parsed slot plan has `soc_target` 50 and `soc_projected` 50

#### Scenario: Discharge slot with a 0% target keeps discharging
- **WHEN** a discharge slot has a planned SoC target of 0 and live SoC is 49%
- **THEN** the controller selects `self_consumption`, not `idle`

# Spec Delta

## MODIFIED Requirements

### Requirement: Secrets masked in bundled config versions
In the bundled database copy, secret-named keys inside stored config versions (`config_versions.yaml_blob`) SHALL be masked with the same rule as the config, and latitude and longitude SHALL be rounded to one decimal as in the bundled config. A stored version that cannot be parsed SHALL be replaced by a placeholder. All other database content SHALL be left intact.

#### Scenario: Stored version with a secret
- **WHEN** a stored config version contains `api_key: abc`
- **THEN** the bundled copy has `<redacted>` for it and the live database still has the original

#### Scenario: Stored version with coordinates
- **WHEN** a stored config version contains `latitude: 55.123` and `longitude: 13.456`
- **THEN** the bundled copy has `55.1` and `13.5` and the live database and the raw snapshot download still have the exact values

#### Scenario: Masking fails
- **WHEN** masking the bundled database copy raises an error
- **THEN** the bundle has no `planner_learning.db` and the manifest lists it as `error: could not mask config versions`
- **AND** the rest of the bundle is still returned

#### Scenario: Other tables untouched
- **WHEN** the bundle database is compared with the live database
- **THEN** every table except `config_versions` has identical rows

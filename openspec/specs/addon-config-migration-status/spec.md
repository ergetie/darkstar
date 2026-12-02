# addon-config-migration-status Specification

## Purpose
The Home Assistant add-on bootstrap reports the real outcome of config migration at startup and always lets startup continue.

## Requirements

### Requirement: Bootstrap reports the real migration outcome
The add-on bootstrap SHALL log "Config migration completed" only when migration actually ran to completion (config migrated, or already up to date). When migration was skipped or failed, it SHALL log a clear failure or skip message that states the reason category, and SHALL NOT log the success message.

#### Scenario: Malformed YAML is not reported as success
- **WHEN** the user config file cannot be parsed as YAML
- **THEN** the bootstrap SHALL log that migration was skipped or failed
- **AND** it SHALL NOT log "Config migration completed"
- **AND** the config file SHALL NOT be modified

#### Scenario: Structurally invalid config is not reported as success
- **WHEN** the user config is empty, not a mapping, or fails structure validation
- **THEN** the bootstrap SHALL log that migration was skipped or failed
- **AND** it SHALL NOT log "Config migration completed"

#### Scenario: Failed write is not reported as success
- **WHEN** migration produced changes but writing the config file failed or was aborted
- **THEN** the bootstrap SHALL log a failure
- **AND** it SHALL NOT log "Config migration completed"

#### Scenario: Successful migration is reported
- **WHEN** migration completes and any needed write succeeds, or nothing needed changing
- **THEN** the bootstrap SHALL log "Config migration completed"

### Requirement: Migration failure never stops add-on startup
A skipped or failed config migration SHALL NOT make the bootstrap exit non-zero or raise, so the add-on does not enter a restart loop.

#### Scenario: Startup continues after failed migration
- **WHEN** migration is skipped or fails
- **THEN** the bootstrap SHALL still apply secrets and add-on options and print the status banner
- **AND** it SHALL return exit code 0

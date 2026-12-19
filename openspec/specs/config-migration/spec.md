# Spec: Config Migration

## Purpose

Defines the behaviour of `migrate_config()` — the startup routine responsible for bringing user config files up to the current schema. The migration MUST be safe, idempotent, and non-destructive: it may only write when a change is required, must preserve user values, and must never corrupt a config file that fails structural validation.

## Requirements

### Requirement: Fully-migrated configs are not modified on startup
A config already at `config_version=2` with no deprecated keys SHALL pass through `migrate_config()` without any file write occurring.

#### Scenario: Idempotent startup for clean config
- **WHEN** `migrate_config()` is called with a config at `config_version=2` and no deprecated keys present
- **THEN** the config file SHALL NOT be written to disk
- **AND** the function SHALL complete without error

#### Scenario: Deprecated keys are still removed at startup
- **WHEN** `migrate_config()` is called with a config at `config_version=2` that contains a deprecated root-level key (e.g., `deferrable_loads`, `ev_charger`, `solar_array`, `version`, `schedule_future_only`)
- **THEN** the deprecated key SHALL be removed from the written config
- **AND** all other user values SHALL be preserved

#### Scenario: Deprecated nested keys are still removed at startup
- **WHEN** `migrate_config()` is called and the config contains deprecated keys under `executor.inverter` (e.g., `work_mode_entity`, `soc_target_entity`) or deprecated flat keys under `water_heating`
- **THEN** those deprecated nested keys SHALL be removed
- **AND** all sibling keys that are not deprecated SHALL be preserved

### Requirement: Migration sets config_version explicitly
`migrate_config()` SHALL set `config_version` to the current schema version (2) as a dedicated migration step, independent of the template merge. This step SHALL run whenever `config_version` is missing or lower than the current version, and SHALL mark the config as changed so the write occurs even if the template merge is skipped (default template missing, or unreadable).

#### Scenario: Missing config_version is set without the template merge
- **WHEN** `migrate_config()` runs on a config that has no `config_version`
- **AND** the default template is missing or fails to load (template merge skipped)
- **THEN** the written config SHALL have `config_version: 2`
- **AND** the write SHALL occur even though the template merge did not run

#### Scenario: Config version below current is raised
- **WHEN** `migrate_config()` runs on a config with `config_version: 1`
- **THEN** the written config SHALL have `config_version: 2`

#### Scenario: Higher config version is not downgraded
- **WHEN** `migrate_config()` runs on a config with `config_version` greater than the current version
- **THEN** the `config_version` SHALL NOT be lowered

#### Scenario: Clean current-version config still writes nothing
- **WHEN** `migrate_config()` runs on a config already at `config_version: 2` with no deprecated keys and no other migration changes
- **THEN** no file write SHALL occur (idempotency preserved)

### Requirement: Critical user values are preserved through template merge
The template merge step SHALL never overwrite user-configured values with template defaults.

#### Scenario: User values survive merge with updated template
- **WHEN** `migrate_config()` runs the template merge and the default template has a key with a different value than the user config
- **THEN** the user's value SHALL be kept in the final config
- **AND** new keys present in the template but absent in the user config SHALL be added with their default values

#### Scenario: Backup is created before any write
- **WHEN** `migrate_config()` determines a write is needed
- **THEN** a timestamped backup of the current config SHALL be created before writing
- **AND** the backup SHALL be stored in the persistent backup directory

### Requirement: Corrupt or missing config is handled safely
`migrate_config()` SHALL abort without writing if the config fails structure validation, preventing data loss.

#### Scenario: Structurally invalid config aborts migration
- **WHEN** `migrate_config()` loads a config that fails `_validate_config_structure()`
- **THEN** migration SHALL be aborted
- **AND** the config file SHALL NOT be modified
- **AND** an error SHALL be logged

#### Scenario: Missing config file is a no-op
- **WHEN** `migrate_config()` is called and the config file does not exist
- **THEN** the function SHALL return without error
- **AND** no file SHALL be created

### Requirement: Strip deprecated EV goal fields from chargers

The migration SHALL remove all deprecated EV goal fields from every `ev_chargers[]` entry, logging each removal. The set of deprecated field names SHALL be defined in exactly one module and shared with the executor's deprecation warning.

#### Scenario: Legacy departure_time stripped
- **WHEN** a charger entry contains `departure_time: 1200` (or any value, valid or malformed)
- **THEN** after migration the entry SHALL NOT contain a `departure_time` key
- **AND** a config file write SHALL occur (with the standard automatic backup)

#### Scenario: Legacy penalty_levels stripped
- **WHEN** a charger entry contains a `penalty_levels` list
- **THEN** after migration the entry SHALL NOT contain a `penalty_levels` key

#### Scenario: Clean config untouched
- **WHEN** no charger entry contains any deprecated goal field
- **THEN** this migration step SHALL report no change (idempotent, no write triggered by this step)

#### Scenario: Fields removed
- **WHEN** an `ev_chargers[]` entry contains any of `departure_time`, `penalty_levels`, `target_soc_percent`, `ready_by`, `repeat`, `n_days`, `ready_by_date`, or `keep_on_after_target`
- **THEN** the migration removes them and logs each removal

#### Scenario: Single source for deprecated names
- **WHEN** the migration and the executor's deprecation warning need the deprecated field names
- **THEN** both use the one shared definition, with no duplicated hand-maintained lists

#### Scenario: Recovery path
- **WHEN** old values need to be recovered
- **THEN** they are not preserved anywhere in the config and the migration's standard automatic backup is the only recovery path

### Requirement: Migrate executor EV charger settings into first charger
The migration SHALL copy `executor.ev_charger.switch_entity`, `executor.ev_charger.replan_on_plugin`, and `executor.ev_charger.replan_on_unplug` into the first enabled `ev_chargers[]` entry, only if those fields are not already set on that entry.

This migration step SHALL run **before** `remove_deprecated_keys()` is called. The deprecated key removal step MUST NOT execute before all field migration steps complete, as the migration reads from paths that are listed as deprecated.

#### Scenario: Switch entity migrated
- **WHEN** `executor.ev_charger.switch_entity: "switch.wallbox"` exists
- **AND** the first enabled charger has no `switch_entity` field
- **THEN** the first enabled charger SHALL have `switch_entity: "switch.wallbox"` after migration

#### Scenario: Replan settings migrated with defaults preserved
- **WHEN** `executor.ev_charger.replan_on_plugin: true` and `executor.ev_charger.replan_on_unplug: false` exist
- **AND** the first enabled charger has no replan fields
- **THEN** the first enabled charger SHALL have `replan_on_plugin: true` and `replan_on_unplug: false`

#### Scenario: Existing per-device settings preserved
- **WHEN** the first enabled charger already has `switch_entity: "switch.other"`
- **THEN** that value SHALL NOT be overwritten by the executor.ev_charger migration

#### Scenario: Migration runs before deprecated key removal
- **WHEN** `executor.ev_charger.switch_entity` is listed in `DEPRECATED_NESTED_KEYS`
- **AND** migration has not yet run
- **THEN** `_migrate_ev_charger_fields()` SHALL execute before `remove_deprecated_keys()`
- **AND** the switch entity value SHALL be present in `ev_chargers[0]` after both steps complete

### Requirement: Deprecate migrated global EV settings
After migration, the following paths SHALL be added to the deprecated keys registry: `ev_departure_time` (root level), `executor.ev_charger.switch_entity`, `executor.ev_charger.replan_on_plugin`, `executor.ev_charger.replan_on_unplug`. These SHALL be removed from the config file during the deprecated-key cleanup phase.

#### Scenario: Deprecated keys removed after migration
- **WHEN** migration completes and deprecated key removal runs
- **THEN** `ev_departure_time` SHALL no longer exist at root level
- **AND** `executor.ev_charger.switch_entity`, `executor.ev_charger.replan_on_plugin`, `executor.ev_charger.replan_on_unplug` SHALL no longer exist

#### Scenario: executor.ev_charger section cleaned up
- **WHEN** all keys under `executor.ev_charger` have been migrated and deprecated
- **AND** no non-deprecated keys remain under `executor.ev_charger`
- **THEN** the entire `executor.ev_charger` section SHALL be removed

### Requirement: Migration is idempotent
Running the migration multiple times SHALL produce the same result. The migration SHALL only copy values when the target field is absent or empty.

#### Scenario: Second migration run is a no-op
- **WHEN** migration has already run once (per-device fields populated, deprecated keys removed)
- **AND** migration runs again on startup
- **THEN** no config file write SHALL occur

### Requirement: Config default template updated
The `config.default.yaml` template SHALL include the per-device fields `switch_entity`, `replan_on_plugin`, and `replan_on_unplug` in `ev_chargers[]` entries with appropriate defaults. The template SHALL NOT include any deprecated EV goal field (`departure_time`, `penalty_levels`, etc.). The global `ev_departure_time` and `executor.ev_charger` section SHALL be removed from the template.

#### Scenario: New installation gets per-device defaults
- **WHEN** a new user starts with `config.default.yaml`
- **THEN** each `ev_chargers[]` entry SHALL include `switch_entity: ""`, `replan_on_plugin: true`, `replan_on_unplug: false`
- **AND** no `ev_chargers[]` entry SHALL include `departure_time` or `penalty_levels`
- **AND** no global `ev_departure_time` or `executor.ev_charger` section SHALL exist

### Requirement: Template merge output is size-stable across repeated writes
The template merge SHALL take only values from the user config and SHALL take all comments from the template. Writing the same config repeatedly, through either the config save API or startup migration, MUST produce identical output, and every template comment block MUST appear exactly once.

#### Scenario: Repeated saves with a populated list key
- **WHEN** the user config has a non-empty `executor.excess_pv.priority` and the template merge runs 5 times in a row, each run using the previous output as the user config
- **THEN** every output is byte-identical to the first one, and the template's `excess_pv` example comment block appears exactly once

#### Scenario: Already-bloated config self-heals
- **WHEN** the user config contains several duplicated copies of a template comment block
- **THEN** after one template merge the output contains that block exactly once, and all user values are unchanged

#### Scenario: User values and quoting preserved
- **WHEN** the template merge runs on a user config with quoted string values and populated list keys
- **THEN** every user value appears unchanged in the output, and quoted strings keep their quote style

### Requirement: Remove balancer replan setting
Startup migration SHALL drop `load_balancing.replan_after_throttled_s` from the user's config when present, log the removal once, and leave all other keys untouched. The key SHALL also be removed from `config.default.yaml`, the settings UI and the docs. The migration SHALL be idempotent.

#### Scenario: Old config
- **WHEN** a config contains `load_balancing.replan_after_throttled_s: 600`
- **THEN** after migration the key is absent and no other key changed

#### Scenario: Fully migrated config
- **WHEN** the config no longer contains the key
- **THEN** it is not modified on startup

### Requirement: Remove balancer pause-delay and severe-overload settings
Startup migration SHALL drop `load_balancing.pause_debounce_s` and `load_balancing.severe_overload_percent` from the user's config when present, log each removal, and leave all other keys untouched. Both keys SHALL be added to the deprecated-key list used by `remove_deprecated_keys` and removed from `config.default.yaml`, the config loader, the API validator, the settings UI and the docs. The migration SHALL be idempotent and SHALL NOT make `replan_after_throttled_s` supported again.

#### Scenario: Old config
- **WHEN** a config contains `load_balancing.pause_debounce_s: 5` and `load_balancing.severe_overload_percent: 125`
- **THEN** it SHALL load without validation errors or user-facing warnings
- **AND** after the startup sweep both keys are absent, each removal is logged, the result is written through the existing atomic write with backup, and no other key changed

#### Scenario: Fully migrated config
- **WHEN** the config contains neither key
- **THEN** it is not modified on startup

#### Scenario: Template merge does not bring the keys back
- **WHEN** the template merge runs on a config without the keys
- **THEN** the keys SHALL NOT be re-added, because `config.default.yaml` no longer contains them

### Requirement: Remove stray battery kW limit keys
Startup migration SHALL drop `battery.max_charge_power_kw` and `battery.max_discharge_power_kw` from the user's config when present, log each removal, and leave all other keys (including `max_charge_a`, `max_discharge_a`, `max_charge_w`, `max_discharge_w`) untouched. The migration SHALL be idempotent.

#### Scenario: Old config
- **WHEN** a config contains `battery.max_charge_power_kw: 8` and `battery.max_discharge_power_kw: 8`
- **THEN** after migration both keys are absent and no other battery key changed

#### Scenario: Fully migrated config
- **WHEN** the config contains neither key
- **THEN** it is not modified on startup

### Requirement: Water heater load phases migrate to the device
`migrate_config()` SHALL, for each `load_balancing.loads[]` entry with `device_type: water_heater` that has a `phases` key, copy those phases to the `water_heaters[]` entry whose `id` equals the load's `device_id` (only when that heater has no `phases` yet), and then remove `phases` from the load entry. Entries of other device types SHALL NOT be changed. The step SHALL be idempotent.

#### Scenario: Phases moved
- **WHEN** `loads` has `{device_type: water_heater, device_id: main_tank, phases: [3]}` and `water_heaters` has `main_tank` without `phases`
- **THEN** `water_heaters[main_tank].phases` is `[3]` and the load entry no longer has `phases`

#### Scenario: Device already has phases
- **WHEN** the heater already has `phases: [1]` and the load has `phases: [3]`
- **THEN** the heater keeps `[1]`, a warning is logged, and the load's `phases` is still removed

#### Scenario: No matching heater
- **WHEN** no heater has the load's `device_id`
- **THEN** the load entry keeps its `phases` and a warning is logged

#### Scenario: Custom load untouched
- **WHEN** a `custom_entity` load has `phases: [2]`
- **THEN** it is unchanged

#### Scenario: Second run
- **WHEN** the migration runs again on a migrated config
- **THEN** nothing changes and no write occurs

### Requirement: Explicit empty equipment lists survive template merge
When merging user config into the template, an explicitly present empty list for `water_heaters`, `ev_chargers` or `solar_arrays` SHALL replace the template default list. A key that is absent from the user config SHALL keep the template default. This SHALL apply to both the Settings save path and startup migration.

#### Scenario: Saving an empty list removes all rows
- **WHEN** the user saves `water_heaters: []` (or `ev_chargers: []`, or `system.solar_arrays: []`) from Settings
- **THEN** the written config SHALL contain an empty list for that key
- **AND** no template default row SHALL be restored

#### Scenario: Startup migration keeps an empty list
- **WHEN** `migrate_config()` runs on a config whose `water_heaters`, `ev_chargers` or `system.solar_arrays` is an empty list
- **THEN** the list SHALL remain empty after migration
- **AND** the migration SHALL NOT report the removal as a lost critical value

#### Scenario: Missing key keeps the default
- **WHEN** the user config does not contain the `water_heaters`, `ev_chargers` or `system.solar_arrays` key
- **THEN** the template default rows SHALL be used

#### Scenario: Non-empty lists still merge by unique key
- **WHEN** the user config has a non-empty list for one of these keys
- **THEN** user entries SHALL replace the defaults, with missing fields filled from the matching default entry

### Requirement: Vacation end_date migrates to a local end datetime
Migration SHALL replace `water_heating.vacation_mode.end_date` with `start: ""` and `end`, where a valid `YYYY-MM-DD` becomes `<date>T23:59` and an empty or invalid value becomes an empty `end`. `enabled` SHALL be preserved. The migration SHALL be idempotent and write nothing when already migrated.

#### Scenario: Legacy UI-written config
- **GIVEN** `enabled: true` and `end_date: "2026-12-30"`
- **WHEN** the config is migrated
- **THEN** `end` is `2026-12-30T23:59`, `enabled` is true and `end_date` is gone

#### Scenario: Legacy enabled without end date
- **GIVEN** `enabled: true` and `end_date: ""`
- **WHEN** the config is migrated
- **THEN** `end` is empty and vacation stays active until turned off

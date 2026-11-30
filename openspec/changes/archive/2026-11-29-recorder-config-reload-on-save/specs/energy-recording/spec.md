## ADDED Requirements

### Requirement: Recorder applies changed configuration without a restart

The in-process `RecorderService` SHALL apply changes to `config.yaml` (UI save or hand edit) to subsequent slot recordings without a restart. At the start of each slot, after its initial wait, it SHALL parse the file only when its `st_mtime_ns` differs from the last successfully loaded value.

#### Scenario: Changed load sensor applies to the next slot
- **WHEN** `input_sensors.load_power` in `config.yaml` is changed (UI save or hand edit) while the recorder is running
- **THEN** the next slot is recorded with the new load sensor
- **AND** no restart is required

#### Scenario: Newly enabled device is recorded
- **WHEN** an EV charger or water heater is enabled in `config.yaml`
- **THEN** the next slot records that device's energy from its configured sensor

#### Scenario: Unchanged file is not parsed
- **WHEN** a slot starts and `config.yaml` has the same `st_mtime_ns` as the last successful load
- **THEN** the file is not parsed and the config and `LoadDisaggregator` are unchanged

#### Scenario: Disaggregator rebuilt only on content change
- **WHEN** the mtime changed and the parsed config differs from the one in use
- **THEN** the recorder config is replaced and the `LoadDisaggregator` is rebuilt from it
- **WHEN** the mtime changed but the parsed config equals the one in use
- **THEN** the `LoadDisaggregator` is not rebuilt and the new mtime is stored

#### Scenario: Unreadable config keeps the last good one and retries
- **WHEN** `config.yaml` cannot be stat'ed, read or parsed, or is empty or not a mapping
- **THEN** the recorder keeps its previous config and disaggregator
- **AND** the new mtime is not stored, so the next slot retries
- **AND** one warning is logged per failing mtime, not one per slot
- **WHEN** the file is later fixed
- **THEN** the next slot loads it and applies it

#### Scenario: A slot never mixes old and new config
- **WHEN** a slot recording starts and any retry of that slot occurs
- **THEN** every attempt of that slot uses the config and disaggregator captured once at slot start, after the reload check
- **AND** a config change applies from the following slot

#### Scenario: Restart loads the latest config
- **WHEN** the recorder loop starts
- **THEN** it loads the current `config.yaml` and records its mtime, so the first slot does not re-parse an unchanged file

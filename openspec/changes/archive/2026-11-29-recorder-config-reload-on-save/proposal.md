## Why

`RecorderService` loads `config.yaml` once when its loop starts, so a saved change to `input_sensors.load_power`, or a newly enabled EV charger or water heater, is ignored by recording until the next restart. Seen live: about 21 h of slots were recorded with the old load sensor and EV energy 0, so 8.5 kWh vanished from the energy balance and the battery benchmark counted it as stored energy. Every other service already follows saved settings; the recorder is the gap.

## What Changes

- Add `RecorderService.reload_config_if_changed()`, called at slot start in `_record_with_retry` (after the 5 s sleep). It does a cheap `Path("config.yaml").stat().st_mtime_ns` check and parses the file only when the mtime differs from the last successfully loaded one. This picks up both UI saves and hand edits at the next slot, following the `LearningEngine.reload_config_if_changed` and `ha_client` mtime-cache patterns.
- On a successful parse: store the new mtime; replace the recorder's config and rebuild `LoadDisaggregator` only when the parsed config differs from the current one.
- On any failure (stat error, unreadable file, YAML error, empty or non-dict content): keep the last good config and do not store the new mtime, so the next slot retries automatically. Warn once per failing mtime, not every 15 min slot.
- `_record_with_retry` takes one local reference to the config and disaggregator at slot start, after the reload check, and uses it for every attempt of that slot, so a reload never mixes old and new config inside one recording.
- The startup load in `_loop` also records the file's mtime.
- No change to the config save endpoint: there is no save-time notification to the recorder.
- Adapt the contributor PR's (#10, commit a74fd3e9) tests to the mtime-gated trigger.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `energy-recording`: the live recorder applies changed configuration (saved or hand-edited) to subsequent slots without a restart, atomically per slot.

## Impact

- `backend/services/recorder_service.py` (new `reload_config_if_changed`, mtime tracking, local config snapshot per slot)
- `tests/backend/services/test_recorder_service.py`
- No change to `backend/api/routers/config.py`, no schema, dependency, API-contract or config-key changes.

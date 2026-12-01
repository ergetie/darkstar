# Proposal

## Why

GitHub #6 showed two privacy leaks in diagnostics. The HA WebSocket client debug-logs every `state_changed` event whose entity id contains "ev", which matches every `device_tracker.*` ("d**ev**ice"), so unrelated household entities land in `darkstar.log` and the bundle. The bundled database copy also keeps exact latitude/longitude inside `config_versions.yaml_blob`, although the bundled `config.yaml` rounds them.

## What Changes

- Remove the leftover F50 "ev" substring debug log in `backend/ha_socket.py` (lines 362-366). State changes of monitored entities are already handled by `_handle_state_change`.
- Round `latitude`/`longitude` to one decimal in `config_versions.yaml_blob` of the bundled database copy, as `redact_config` does. Snapshot copy only; the live database and the raw snapshot download are untouched.
- Add tests for both and update the `diagnostics-export` spec.

## Capabilities

### New Capabilities
None.

### Modified Capabilities
- `ha-websocket`: new requirement that unmonitored entities are never logged.
- `diagnostics-export`: "Secrets masked in bundled config versions" also covers coordinate rounding.

## Impact

- `backend/ha_socket.py`, `backend/core/redaction.py`.
- Tests: `tests/backend/test_ha_socket.py`, `tests/core/test_redaction.py`, `tests/api/test_diagnostics_export.py`.
- No schema, dependency or API changes.

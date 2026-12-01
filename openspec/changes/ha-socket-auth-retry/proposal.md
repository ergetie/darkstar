# Proposal

## Why

When Home Assistant answers the websocket handshake with anything other than `auth_ok` (expired or wrong token, HA still booting), `HAWebSocketClient.connect()` returns instead of retrying (`backend/ha_socket.py:262-264`). The listener thread ends, but `_ha_client` stays set with `running=True`, so `start_ha_socket_client()` never recreates it (`:1181`) and `get_ha_socket_status()` keeps reporting `"running"` (`:1228`). Live dashboard updates stay dead until a full restart, even after the token is fixed, and nothing in status or health says so.

## What Changes

- Treat a non-`auth_ok` reply like any other connection failure: record it, back off, and retry instead of ending the thread.
- Replace the fixed 5 s retry sleep with a capped exponential backoff that resets after a successful authentication; the first retry stays at 5 s.
- Re-read the HA URL and token from `secrets.yaml` before every reconnect attempt, so a corrected token is picked up without a restart.
- Make the config-save reload recover a listener whose thread has died, not only refresh the entity mapping.
- Report real thread liveness and connection state in `get_ha_socket_status()` (served by `backend/api/routers/ha.py:404` and `debug.py:216`): `"running"` only when the thread is alive, plus `connected` and the last auth failure.
- Add a non-critical health warning when the listener is not running or is failing authentication.
- Add a regression test for the auth-failure path (and for restart/status after a dead thread).

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `ha-websocket`: adds requirements for reconnect-with-backoff on authentication failure, credential re-read on reconnect, truthful status/liveness reporting, and listener recovery.

## Impact

- `backend/ha_socket.py`: `connect()` auth branch and retry sleep, `start()`, `get_ha_socket_status()`, `start_ha_socket_client()`, `reload_*` helpers.
- `backend/api/routers/config.py`: config-save reload path (only if recovery is routed through it).
- `backend/health.py`: new warning check in `check_all`.
- `tests/backend/test_ha_socket.py` and a health test.
- No config schema, database, dependency, or frontend changes. Status JSON gains additive fields.

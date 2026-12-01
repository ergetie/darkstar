# Tasks

## 1. Reconnect on authentication failure

- [ ] 1.1 In `backend/ha_socket.py` `connect()`, replace the `return` on non-`auth_ok` with the shared retry path (no token in the log), record `last_auth_error`, and clear it on `auth_ok`. Verify: new test where the first connection replies `auth_invalid` and the second `auth_ok`; `websockets.connect` is called twice and the client keeps running.
- [ ] 1.2 Implement capped exponential backoff (5 s doubling; cap 300 s after an auth rejection, 60 s after a network error; reset after `auth_ok`) with `stop()`-aware waiting. Verify: tests assert network sequence 5, 10, 20, 40, 60, 60, auth sequence 5, 10, 20, 40, 80, 160, 300, 300, and a reset to 5; existing `test_connect_retries_after_socket_error` still passes.
- [ ] 1.3 Reload URL and token via `_load_config()` at the start of each attempt. Verify: test where `load_home_assistant_config` returns token A, then B, and the second auth message carries B.

## 2. Liveness, status and recovery

- [ ] 2.1 Store the thread handle in `start()`; track `connected`; extend `get_ha_socket_status()` with `connected`, `thread_alive`, `last_auth_error`, and status `running`/`dead`/`stopped`. Verify: unit tests for each status including a client with `running=True` and a finished thread reporting `dead`.
- [ ] 2.2 Make `start_ha_socket_client()` and the config-save reload restart a dead, non-stopped listener without duplicating a live one. Verify: tests with a dead and a live fake thread; `Thread` started once or not at all respectively.

## 3. Health warning

- [ ] 3.1 Add fail-open `check_ha_socket` in `backend/health.py` (warning severity, category `ha_socket`) and call it from `check_all`. Verify: tests for auth-failing, dead, healthy and not-started states.

## 4. Verification

- [ ] 4.1 Run `UV_NO_SYNC=1 uv run python -m pytest tests/backend/test_ha_socket.py tests/health -v` and `./scripts/lint.sh`; both pass with no changes to `ha_socket.py` lines owned by `github-6-privacy` (debug log near the listen loop).

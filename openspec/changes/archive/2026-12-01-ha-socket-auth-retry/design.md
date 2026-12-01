# Design

## Context

`connect()` (`backend/ha_socket.py`) loops while `self.running`. Socket errors fall to `except Exception` and sleep a fixed 5 s ; the non-`auth_ok` branch instead `return`s , ending `asyncio.run(...)` in the `HA-WebSocket` daemon thread (`start()`). The thread handle is not stored. `reload_monitored_entities()` already calls `_load_config()` (URL/token) as well as rebuilding the entity map, but it only mutates a client whose thread may be dead. The module global `_ha_client` is created once. See proposal.md for motivation.

## Goals / Non-Goals

**Goals:**
- Auth failure retries like any other connection failure, with capped exponential backoff.
- A corrected token is used without restart.
- Status and health tell the truth about the thread.

**Non-Goals:**
- Distinguishing "bad token" from "HA booting" with different policies.
- Frontend UI for the new status fields.
- Changing the entity mapping, state handling, or the entity filtering in the listen loop (the F50 debug log was removed by the archived `github-6-privacy` change; the "No logging of unmonitored entities" requirement must keep holding).

## Decisions

1. **Handle the auth reply inside the existing retry loop.** Replace `return` with raising a small internal exception (or equivalent flow) that the existing `except` path handles, so one backoff path serves all failures. Log only the reply `type`/`message`, never the token. Alternative: a separate auth-retry loop; rejected as duplicate logic.
2. **Backoff 5 s doubling, reset on `auth_ok`; cap 300 s after an auth rejection, 60 s after a network error** (user decision 2026-12-01). Reuses the existing 5 s first step so `test_connect_retries_after_socket_error` (`sleep(5)`) stays valid. The longer auth cap keeps repeated bad-token attempts well below Home Assistant's failed-login IP ban threshold; the 60 s network cap recovers quickly after HA restarts. The cap is chosen per attempt from the type of the latest failure; one shared delay counter. Sleep is split into short slices (or checks `running`) so `stop()` is honored promptly.
3. **Reload credentials at the top of each attempt** by calling `_load_config()`. This makes token correction work with no extra trigger and also covers the add-on case where the Supervisor token is refreshed. `_load_config` assigns `url`/`token` atomically enough for a single reader; entity mapping is left to the config-save path.
4. **Store the thread handle and expose liveness.** `start()` keeps the `Thread`; a `thread_alive` helper drives status: `"running"` (running and alive), `"dead"` (running, thread ended), `"stopped"`. Add `connected` (set after `auth_ok`, cleared on disconnect), and `last_auth_error` (reply type/message plus timestamp, cleared on `auth_ok`) to `stats`/status. Additive; existing keys unchanged.
5. **Recovery.** `start_ha_socket_client()` and the config-save reload restart the thread when the client exists, is not stopped, and the thread is dead (without recreating the client, so `latest_values`/stats persist). Also guards against a thread that crashed outside `connect()`'s try (`_run_ws` catch in `start()`).
6. **Health.** New `check_ha_socket` in `backend/health.py` called from `check_all`, fail-open, warning severity (planner and executor use REST, so this is not critical). Reads `get_ha_socket_status()`; silent for `not_started`.
7. **Edit footprint.** Touches the auth branch and `except` sleep in `connect()`, and `start()`/status/start/reload functions. Does not add any logging of unmonitored entities (see the main spec requirement "No logging of unmonitored entities").

## Risks / Trade-offs

- [Reconnect hammering HA with a bad token] → 300 s cap for auth rejections keeps failed logins to about 12/hour. A corrected token can take up to 5 min to be picked up; acceptable.
- [Log noise while auth is broken] → log at error on the first failure of a streak, then at a lower level or only on cap-interval; message carries no secrets.
- [Config reload racing the listener reading `self.token`] → plain attribute reads/writes; worst case one attempt uses the previous value.
- [Health warning shown while HA is merely rebooting] → warning only, clears on reconnect.

## Open Questions

- None (auth cap resolved: 300 s).

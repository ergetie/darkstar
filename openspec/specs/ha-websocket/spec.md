## Purpose

Provides a persistent WebSocket connection to Home Assistant for real-time state updates and event-driven communication.

## Requirements

### Requirement: HA WebSocket client has a stop method

`HAWebSocketClient` SHALL have a `stop()` method that sets `self.running = False`, causing the `connect()` loop to exit. A module-level `stop_ha_socket_client()` function SHALL call this on the global `_ha_client` instance.

#### Scenario: stop() causes connect loop to exit
- **WHEN** `stop()` is called on a running `HAWebSocketClient`
- **THEN** `self.running` is set to `False`
- **AND THEN** the `connect()` while loop exits on its next iteration
- **AND THEN** the daemon thread completes

#### Scenario: stop() on already-stopped client is a no-op
- **WHEN** `stop()` is called on a client that is already stopped
- **THEN** no error is raised

### Requirement: FastAPI lifespan shuts down the WebSocket client

The FastAPI lifespan shutdown in `backend/main.py` SHALL call `stop_ha_socket_client()` alongside the existing executor, scheduler, and recorder shutdown calls.

#### Scenario: Shutdown stops WebSocket client
- **WHEN** the FastAPI lifespan shutdown runs
- **THEN** `stop_ha_socket_client()` is called
- **AND THEN** the WebSocket client's `running` flag is `False`

### Requirement: No logging of unmonitored entities
The HA WebSocket client SHALL NOT write the entity id or state of an entity that Darkstar does not monitor to the log, at any log level.

#### Scenario: Unmonitored entity changes state
- **WHEN** HA sends a `state_changed` event for `device_tracker.phone` and that entity is not monitored
- **THEN** no log record contains `device_tracker.phone` or its state
- **AND** no state handler is invoked

#### Scenario: Monitored entity changes state
- **WHEN** HA sends a `state_changed` event for a monitored entity
- **THEN** the state change is handled as before

### Requirement: Authentication failure triggers retry with backoff

When Home Assistant replies to the websocket auth message with anything other than `auth_ok`, the client SHALL record the failure, wait, and retry for as long as it is running. It SHALL NOT end the listener thread. The wait between failed attempts SHALL double from 5 seconds up to a cap and SHALL reset to 5 seconds after a successful authentication. The cap SHALL be 300 seconds after an auth rejection and 60 seconds after a network error. The failure log SHALL NOT contain the access token.

#### Scenario: Non-auth_ok reply is retried
- **WHEN** Home Assistant replies `auth_invalid` to the auth message
- **THEN** the client waits and opens a new connection while `running` is true
- **AND THEN** the listener thread is still alive

#### Scenario: Network backoff grows and is capped at 60 s
- **WHEN** connection attempts fail repeatedly with network errors
- **THEN** the waits are 5 s, 10 s, 20 s, 40 s, then 60 s for every later attempt

#### Scenario: Auth rejection backoff is capped at 300 s
- **WHEN** Home Assistant rejects authentication repeatedly
- **THEN** the waits are 5 s, 10 s, 20 s, 40 s, 80 s, 160 s, then 300 s for every later attempt

#### Scenario: Backoff resets after success
- **WHEN** an attempt authenticates successfully after earlier failures
- **THEN** the next failure waits 5 s again

#### Scenario: Stop interrupts retrying
- **WHEN** `stop()` is called while the client is waiting to retry
- **THEN** no further connection attempt is made and the thread exits

### Requirement: Credentials are re-read on every reconnect

Before each connection attempt the client SHALL reload the Home Assistant URL and token from `secrets.yaml`, so a corrected token takes effect on the next retry without a restart or a config save.

#### Scenario: Corrected token is used on retry
- **WHEN** authentication fails with token A and `secrets.yaml` then holds token B
- **THEN** the next attempt authenticates with token B
- **AND THEN** live updates resume once Home Assistant accepts it

### Requirement: Socket status reflects real liveness

`get_ha_socket_status()` SHALL report `"running"` only while the listener thread is alive and the client has not been stopped. When the client believes it is running but its thread has ended, status SHALL be `"dead"`. The response SHALL also expose `connected` (an authenticated connection is currently open) and the most recent authentication failure, without exposing the token. Existing fields are preserved.

#### Scenario: Auth failure is visible
- **WHEN** the client is retrying after an `auth_invalid` reply
- **THEN** status is `"running"`, `connected` is false, and the last auth failure is reported

#### Scenario: Dead thread is not reported as running
- **WHEN** the listener thread has exited while `running` is still true
- **THEN** status is `"dead"`

### Requirement: Dead listener is recovered

Starting the client or saving the configuration SHALL restart the listener thread when a client exists but its thread is no longer alive and it has not been stopped. A live listener SHALL NOT be duplicated.

#### Scenario: Config save revives a dead listener
- **WHEN** the listener thread is dead and the configuration is saved
- **THEN** a new listener thread is started with the freshly loaded credentials

#### Scenario: Live listener is left alone
- **WHEN** the listener thread is alive and the configuration is saved
- **THEN** no second thread is started

### Requirement: Health reports a failing live-update listener

The health check SHALL add a warning-severity issue in the `ha_socket` category when the listener has been started but is dead or has failed authentication on its latest attempt. The issue SHALL NOT be critical, and nothing SHALL be reported when the client was never started.

#### Scenario: Auth failure raises a warning
- **WHEN** the latest websocket authentication attempt failed
- **THEN** health includes a warning that live updates are unavailable, with guidance to check the Home Assistant token

#### Scenario: Healthy listener raises nothing
- **WHEN** the listener is alive and connected
- **THEN** health includes no `ha_socket` issue

### Requirement: Vacation entity change requests a replan
When the entity mapped to `input_sensors.vacation_mode` changes between on and off, the client SHALL still emit `ha_entity_change` and SHALL request an immediate replan. The first value seen after startup or reconnect SHALL be stored without a replan, and repeated identical states SHALL NOT replan.

#### Scenario: Toggle on
- **WHEN** the vacation entity changes from off to on
- **THEN** the event is emitted and one replan is requested

#### Scenario: Reconnect with unchanged state
- **WHEN** the socket reconnects and the entity state is unchanged
- **THEN** no replan is requested

## Purpose

Ensure the dashboard's WebSocket connection recovers reliably from outages — reconnecting indefinitely, reconciling any state missed during the drop, and visibly signaling connection liveness — so a frozen tab is never mistaken for live data.

## Requirements

### Requirement: Dashboard reconnects indefinitely

The dashboard WebSocket client SHALL attempt to reconnect indefinitely after a lost connection, rather than giving up after a fixed number of attempts. Reconnection backoff SHALL remain bounded (delay capped) so reconnection storms are avoided.

#### Scenario: Backend unavailable longer than the old attempt limit

- **WHEN** the backend is unreachable for longer than the previous ~50 s / 10-attempt limit while a dashboard tab is open
- **THEN** the client keeps retrying and reconnects automatically once the backend returns, without a manual page reload

### Requirement: Dashboard refetches state on reconnect

When the WebSocket reconnects after a drop, the dashboard SHALL refetch the full state bundle so any events missed during the outage are reconciled.

#### Scenario: Reconnect after a drop

- **WHEN** the socket fires a reconnect/connect event after having been disconnected
- **THEN** the dashboard re-runs the full state fetch (the same bundle loaded on initial mount), replacing any values that went stale during the outage

### Requirement: Socket is eagerly initialized at app boot

The Socket.IO client singleton SHALL be initialized when the application root layout mounts, not deferred until a page that subscribes to socket events is visited. This ensures the connection state is meaningful on every route from first paint.

#### Scenario: User navigates directly to a non-dashboard route on fresh load

- **WHEN** the application loads with the initial route set to a page that does not subscribe to socket events (e.g. `/settings` or `/debug`)
- **THEN** the Socket.IO client singleton SHALL be created and begin connecting
- **AND** the connection state SHALL reflect the real WebSocket transport status, not a default "unknown" value

### Requirement: Connection state escalates to offline after sustained failure

The connection state SHALL escalate from `connecting` to `offline` when the socket has been in the `connecting` state for more than 10 seconds without a successful `connect` event. This distinguishes a transient reconnect blip from a sustained outage so the operator is not misled by a perpetually "connecting" indicator.

#### Scenario: Transient blip resolves within 10 seconds

- **WHEN** the socket disconnects and reconnects within 10 seconds
- **THEN** the state SHALL remain `connecting` during the blip
- **AND** the state SHALL return to `connected` on the `connect` event
- **AND** the state SHALL NOT pass through `offline`

#### Scenario: Sustained outage exceeds 10 seconds

- **WHEN** the socket has been in the `connecting` state for more than 10 seconds
- **THEN** the state SHALL escalate to `offline`
- **AND** the state SHALL remain `offline` until a `connect` event fires

#### Scenario: Escalation timer resets on each disconnect

- **WHEN** the socket disconnects, reconnects briefly, and disconnects again
- **THEN** the 10-second escalation timer SHALL restart on each `disconnect` event
- **AND** the state SHALL not carry over a stale timer from a prior disconnection

### Requirement: Sidebar shows connection liveness

The sidebar SHALL expose the WebSocket connection state to the operator via a small status dot visible on every route. The dot SHALL distinguish three states — `connecting` (grey, "Connecting…"), `connected` (green with glow, "System Online"), and `offline` (red, "System Offline — reconnecting") — so the operator can tell at a glance whether the displayed data is live, reconciling, or stale due to a sustained outage. No text label is shown; the state is conveyed by color and a tooltip on hover.

#### Scenario: Connection is live

- **WHEN** the socket is in the `connected` state
- **THEN** the sidebar dot SHALL be green with a glow effect
- **AND** the tooltip SHALL read "System Online"

#### Scenario: Connection is initially establishing or transiently reconnecting

- **WHEN** the socket is in the `connecting` state (initial boot or reconnect in progress, <10s elapsed)
- **THEN** the sidebar dot SHALL be grey
- **AND** the tooltip SHALL read "Connecting…"

#### Scenario: Connection has been down for a sustained period

- **WHEN** the socket is in the `offline` state (connecting for >10s without success)
- **THEN** the sidebar dot SHALL be red
- **AND** the tooltip SHALL read "System Offline — reconnecting"

#### Scenario: Indicator is visible on non-dashboard routes

- **WHEN** the user navigates to any route (e.g. `/settings`, `/debug`, `/aurora`)
- **THEN** the sidebar dot SHALL be rendered and reflect the current connection state
- **AND** the dot SHALL update in real time as the socket state changes, without a page reload

### Requirement: EV charger state is refetched on reconnect

When the WebSocket reconnects after a drop, the EV charger state (`GET /api/ev/chargers`) SHALL be refetched, including for the EV card on the dashboard's Energy Resources EV tab, so that goal, manual-charge, schedule and SoC data changed while the client was disconnected or suspended are reconciled. The initial connect on mount SHALL NOT trigger an additional fetch, and a reconnect SHALL trigger exactly one refetch. No fetch SHALL occur while EV is disabled.

#### Scenario: Reconnect after the app was suspended

- **WHEN** the socket status goes from `connected` to a non-connected state and back to `connected` while EV is enabled
- **THEN** `/api/ev/chargers` is requested once and the EV card shows the fresh response

#### Scenario: Reconnect with the Energy Resources EV tab open

- **WHEN** the EV tab of the Energy Resources card is shown and the socket drops and reconnects
- **THEN** `/api/ev/chargers` is requested once by the tab and the card shows the fresh response

#### Scenario: Initial connect

- **WHEN** the dashboard mounts and the socket connects for the first time
- **THEN** only the mount fetch of `/api/ev/chargers` occurs, with no extra reconnect fetch

#### Scenario: EV disabled

- **WHEN** the socket reconnects while EV is disabled
- **THEN** `/api/ev/chargers` is not requested

### Requirement: A new listener receives the current live state
When a view starts listening to `live_metrics` or `executor_status` on a connected socket, the client SHALL request a snapshot and the server SHALL replay its cached payload for the requested events to that client only. Requests made within the same short interval SHALL be merged into one. The replayed load-balancer status SHALL be stamped with the send time.

#### Scenario: Navigating to a page after connect
- **WHEN** the socket is already connected and the user opens a page that shows live values
- **THEN** the page shows the current values without waiting for a sensor to change

#### Scenario: Several listeners mount together
- **WHEN** several components subscribe in the same render
- **THEN** one snapshot request is sent

#### Scenario: Unknown events are ignored
- **WHEN** a client requests an event that cannot be replayed
- **THEN** nothing is sent for it and no error occurs

### Requirement: Load-balancer staleness uses the server clock
The age of load-balancer data SHALL be the difference between the server's send time and its sample time, plus the local time since arrival. The browser clock SHALL NOT be compared with a server timestamp. Data SHALL count as stale when it is older than the larger of three ticks and 15 s, or when the socket is offline.

#### Scenario: Browser clock is wrong
- **WHEN** the browser clock is ten minutes off and fresh data arrives every tick
- **THEN** the data is not shown as stale

### Requirement: A stale load-balancer feed heals itself
While the load-balancer feed is stale and the socket is connected, the client SHALL refetch the status over REST at once and then at most every 15 s until fresh data arrives. An offline socket SHALL remain visible as stale.

#### Scenario: Feed stalls while connected
- **WHEN** no fresh status arrives within the stale limit but the socket is connected
- **THEN** the status is refetched and the view recovers without a page reload

#### Scenario: Offline is not masked
- **WHEN** the socket is offline
- **THEN** the points are shown as stale and no repeated refetch runs

### Requirement: Socket path follows the base tag
The socket path SHALL be derived from the page's `<base href>` when present, and SHALL be the root path otherwise, regardless of the current route.

#### Scenario: Deep link without a base tag
- **WHEN** the page is loaded at `/executor` without a `<base>` tag
- **THEN** the socket connects at `/socket.io/`

#### Scenario: Home Assistant ingress
- **WHEN** the page has a `<base href>` with the ingress prefix
- **THEN** the socket connects below that prefix

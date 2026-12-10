## ADDED Requirements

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

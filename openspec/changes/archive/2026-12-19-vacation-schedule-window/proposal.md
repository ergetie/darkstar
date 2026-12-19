## Why

Vacation mode cannot be scheduled and never ends by itself. The command bar writes `water_heating.vacation_mode.end_date` (a UTC date from `toISOString()`, possibly a day off in Sweden) but no backend code reads it, so water heating stays paused until someone turns it off. The Home Assistant vacation entity is also broken: `forecasts.py` stores it in `input_data["context"]`, while the planner reads `initial_state["vacation_mode"]`, which nothing sets, so toggling the entity does not change the plan. It must work from the UI and from Home Assistant, where it is just a toggle.

## What Changes

- Config `water_heating.vacation_mode` gains `start` and `end` (local datetimes in the config timezone). `end_date` is replaced; a migration converts it. Legacy `enabled: true` without an end stays active until turned off.
- One backend resolver decides the effective vacation state (HA entity ON, or config window active, or legacy enabled without end) and its source (`ui` or `ha`). Planner, API, dashboard, health and executor notifications all use it.
- HA fix: `get_initial_state` sets `initial_state["vacation_mode"]` from the configured entity, so the HA toggle changes the plan. An HA state change of that entity requests an immediate replan.
- Planner blocks water heating per slot from the window start until 12 h before its end, not globally, and softly requires the daily minimum to be heated in those last 12 h so the tank is hot on arrival. An HA toggle has no end and blocks the whole horizon. Anti-legionella keeps working when the window covers the whole horizon.
- Expired windows are cleared automatically at the next plan run, and ignored by the resolver until then.
- New API `GET/POST/DELETE /api/water/vacation`. Turning off an HA-sourced vacation switches the HA entity off through the backend HA action client.
- Command bar: date/time range picker with the existing presets and custom stepper (1/3/7/14/30 days), scheduled future windows, "Scheduled: A to B" / "Active until B" display, cancel. Local dates only.
- Dashboard banner and command bar read the resolver status from the API instead of deriving it.
- Also: onboarding wizard optional vacation switch field, health checks, "vacation started/ended" notifications, settings search guide/aliases, config validation, config migration.

## Capabilities

### New Capabilities
- `vacation-mode`: Schedulable vacation window, HA entity override, single effective-state resolver, expiry, status API, notifications and health checks.

### Modified Capabilities
- `command-bar`: The Vacation popover becomes a date/time range scheduler with presets and cancel.
- `per-device-water-scheduling`: Water heating is blocked per slot inside the vacation window instead of globally.
- `startup-wizard`: The Water heater step offers the optional vacation switch entity.
- `ha-websocket`: A vacation entity state change requests an immediate replan.
- `config-migration`: `vacation_mode.end_date` is migrated to `end`.

## Impact

- Backend: new `backend/core/vacation.py`; `backend/core/ha_client.py`, `backend/api/routers/water.py`, `backend/api/routers/analyst.py`, `backend/ha_socket.py`, `backend/services/scheduler_service.py` (new `ReplanReason`), `backend/services/planner_service.py` (expiry), `backend/config_migration.py`, `backend/core/water_heating.py` (validation), `backend/health.py`, `backend/core/entity_roles.py`.
- Planner: `planner/pipeline.py`, `planner/solver/types.py`, `planner/solver/kepler.py`, `planner/solver/adapter.py`.
- Executor: `executor/config.py`, `executor/actions.py`, `executor/engine.py` (notification), `backend/api/routers/executor.py`.
- Frontend: `CommandBar.tsx`, `Dashboard.tsx`, `lib/api.ts`, onboarding `steps.tsx`, Executor notification toggles, settings `types.ts`, search `guides.ts` and `aliases.ts`.
- Config: `config.default.yaml` (`vacation_mode.start`/`end`, `executor.notifications.on_vacation_change`). No new dependencies, no DB schema change.
- Out of scope: `backend/strategy/engine.py` (never called, untouched); ML `vacation_mode_flag` stays fed from HA history only.

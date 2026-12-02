# Design

## Context

- `_migrate_config` (`backend/config_migration.py`) returns `None` and exits early with only a log on missing file, missing `ruamel`, unreadable or invalid YAML, failed structure validation, missing/invalid default template, and swallowed template-merge exceptions. `_write_config` already returns `bool` but its result is discarded at every call site in `_migrate_config`.
- `_run_migration` (`backend/addon_bootstrap.py`) logs success after any non-raising call. `main()` already returns 0 regardless.
- `PauseRequest.duration_minutes` is read by the router and passed to `engine.pause()`, which ignores it. The router returns `paused_until = get_pause_status()["paused_at"]`. Callers: `frontend/src/lib/api.ts` (`pause(durationMinutes = 60)` sends it; `CommandBar.tsx` calls `Api.executor.pause()` with no args), `tests/executor/test_revert_engine.py` (`engine.pause(60)`), `scripts/verify_*.py` (route listing only). Nothing in the repo reads `paused_until`; no docs or HA integration in the repo reference the parameter.

## Goals / Non-Goals

**Goals:**
- Truthful migration logging with startup always continuing.
- Pause API contract that matches behavior.

**Non-Goals:**
- Timed auto-resume (decided against by the user).
- Changing migration merge logic, backups, or validation rules.
- Changing the `pause_reminder_minutes` behavior.

## Decisions

1. **Migration outcome as an enum-like return.** `_migrate_config` returns a small `MigrationResult` (str Enum: `MIGRATED`, `UNCHANGED`, `SKIPPED`, `FAILED`). `migrate_config` and `_migrate_config_locked` pass it through. Each early return maps to a value: missing file, no ruamel, invalid/empty YAML, failed structure validation -> `SKIPPED` or `FAILED` (unreadable/invalid/validation failure = `FAILED`; missing file or missing ruamel = `SKIPPED`); a write whose `_write_config` returned False -> `FAILED`; successful write -> `MIGRATED`; no changes -> `UNCHANGED`. Template merge exceptions and an aborted critical-value check -> `FAILED`. An explicitly empty `water_heaters`/`ev_chargers`/`solar_arrays` list (kept by the template merge since settings-save-fixes) is a normal migration (`MIGRATED` or `UNCHANGED`), never `SKIPPED`/`FAILED`; a test pins this. A missing/invalid default template with no pending changes is `SKIPPED`; with pending changes the write result decides. Alternative considered: returning `bool`; rejected because it cannot distinguish "nothing to do" from "skipped", and the log wording differs. Existing callers ignore the return, so no call site breaks.
2. **Bootstrap logging.** `_run_migration` logs "Config migration completed" only for `MIGRATED`/`UNCHANGED`; for `SKIPPED`/`FAILED` it logs a `WARNING: config migration <skipped|failed>, config left untouched (see log above)`. The existing `except Exception` stays as a last resort. `_run_migration` returns nothing new that affects exit code; `main()` still returns 0.
3. **Pause API: drop the parameter and the request model.** `PauseRequest` is deleted and `pause_executor()` takes no body parameter. A plain POST pauses the executor.
4. **Response fields.** Return the engine result directly: `{"status": "success", "success": true, "paused_at": ..., "message": ...}` on success; on already-paused return `status: "error"`-compatible fields from the engine (`success: false`, `error`, `paused_at`) with HTTP 200 as today. Deliberate behavior change: before this change the route returned `status: "success"` even when already paused (the engine's failure result was discarded); it now returns `status: "error"` with `success: false`, matching the spec requirement not to claim a new pause (the frontend type already expects `success/paused_at/message/error`). `paused_until` is removed; nothing in the repo consumes it. Keep `status` for compatibility with the current shape.
5. **Engine.** `pause()` loses `duration_minutes`; docstring says the pause lasts until `resume()` and that a reminder notification is sent once after `pause_reminder_minutes`. Update `tests/executor/test_revert_engine.py:212` to `engine.pause()`.
6. **Frontend.** `Api.executor.pause()` takes no argument and posts no body field; response type unchanged.

## Risks / Trade-offs

- External scripts that read `paused_until` would get a missing key. It was always the pause start time, never an end, so no correct consumer can exist; accepted and noted in tasks as a release-note candidate (maintainer decides; `docs/RELEASE_NOTES.md` is not edited here).
- Mapping early returns to `SKIPPED` vs `FAILED`: confirmed by the user 2026-12-01 (missing file or ruamel = `SKIPPED`); tests pin the mapping so it stays stable.
- `docs/` changes need user approval; none are planned.

## Open Questions

- None.

# Proposal

## Why

Two small correctness gaps where Darkstar reports something it did not do. Add-on startup logs "Config migration completed" even when migration was skipped or its write failed, which misleads anyone reading logs while debugging a broken config. The executor pause API accepts `duration_minutes` but ignores it and returns `paused_until` equal to the pause start time, which is wrong and implies a timed pause that does not exist.

## What Changes

- Config migration returns an explicit outcome (migrated, unchanged, skipped, failed) instead of `None`; the add-on bootstrap logs the real outcome and never claims success after a skip or failed write. Startup continues in every case (no crash loop, config left untouched on failure).
- `POST /api/executor/pause` no longer takes or documents `duration_minutes`. A body that still contains it is accepted and the field is ignored (backward compatible). The response no longer contains the misleading `paused_until`; it returns the engine's real result (`success`, `paused_at`, `message`, or `error` when already paused).
- `executor.pause()` drops the unused `duration_minutes` argument and its docstring is corrected: the only timer is the `pause_reminder_minutes` notification, which does not end the pause.
- Frontend `Api.executor.pause` stops sending `duration_minutes`.
- No timed auto-resume is added (decided by the user).

## Capabilities

### New Capabilities
- `addon-config-migration-status`: the add-on bootstrap reports the true config migration outcome and keeps starting.
- `executor-pause-api`: the executor pause endpoint contract and response fields.

### Modified Capabilities

## Impact

- `backend/config_migration.py` (`migrate_config`, `_migrate_config`, `_migrate_config_locked` return type), `backend/addon_bootstrap.py` (`_run_migration`).
- `backend/api/routers/executor.py`, `executor/engine.py`, `frontend/src/lib/api.ts`.
- Tests: `tests/test_addon_run_sh.py` (or a new bootstrap test file), `tests/executor/test_revert_engine.py` (calls `pause(60)`), new pause API test.
- Existing callers of `migrate_config` ignore the return value, so they are unaffected.

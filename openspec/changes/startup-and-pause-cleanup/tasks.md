# Tasks

## 1. Config migration status

- [ ] 1.1 Add a `MigrationResult` enum in `backend/config_migration.py` and make `_migrate_config`, `_migrate_config_locked` and `migrate_config` return it; map every early return, swallowed exception and `_write_config` result per design decision 1
- [ ] 1.2 Update `_run_migration` in `backend/addon_bootstrap.py` to log success only for `MIGRATED`/`UNCHANGED` and a clear skipped/failed message otherwise; keep the broad exception guard and exit code 0
- [ ] 1.3 Add tests: malformed YAML (no success log, file untouched), failed structure validation, failed write (patch `_write_config` to return False), successful migration, and `main()` returning 0 with continued secrets/options handling after a failed migration
- [ ] 1.4 Confirm existing migration tests still pass (callers ignore the return value)

## 2. Pause API cleanup

- [ ] 2.1 Remove `duration_minutes` from `executor.pause()` in `executor/engine.py`, fix its docstring (pause lasts until resume; reminder is notification only), and update `tests/executor/test_revert_engine.py` call
- [ ] 2.2 Replace `PauseRequest` in `backend/api/routers/executor.py` so an empty body and a legacy `{"duration_minutes": N}` body both succeed; return the engine result fields (`success`, `paused_at`, `message`/`error`) plus `status`, without `paused_until`; update the route description
- [ ] 2.3 Update `Api.executor.pause` in `frontend/src/lib/api.ts` to send no duration
- [ ] 2.4 Add API tests: empty body pauses, legacy `duration_minutes` body is ignored, response has real `paused_at` and no `paused_until`, second pause reports already paused

## 3. Verification

- [ ] 3.1 Run the affected tests with `UV_NO_SYNC=1 uv run python -m pytest` and `./scripts/lint.sh`; run frontend type check/lint for `api.ts`
- [ ] 3.2 Run `openspec validate startup-and-pause-cleanup`

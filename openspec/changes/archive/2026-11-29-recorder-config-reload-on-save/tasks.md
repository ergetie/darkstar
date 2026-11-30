## 1. Recorder service

- [x] 1.1 In `backend/services/recorder_service.py`, replace the PR's `_refresh_config` with `reload_config_if_changed()`: stat `config.yaml` `st_mtime_ns`; return without parsing when equal to the last loaded mtime; otherwise parse via `_read_config()` (raises; `_load_config()` wraps it for startup)
- [x] 1.2 On success (non-empty dict): store the new mtime, clear the failed marker; replace `_config` and rebuild `LoadDisaggregator` only if the dict differs from the current config (info log); equal content only stores the mtime
- [x] 1.3 On failure (stat error, empty or non-dict result): keep the last good config and disaggregator, do not store the new mtime, warn once per failing mtime with the error reason (track last failed mtime) so a persistent failure does not warn every slot
- [x] 1.4 In `_record_with_retry`, replace the `self._refresh_config()` call with `reload_config_if_changed()` after the initial 5 s sleep, then read `config = self._config` and `disaggregator = self._disaggregator` once and pass those locals in every attempt
- [x] 1.5 In `_loop`, record the config mtime at the startup load (captured before parsing); build the disaggregator from `self._config` as today

## 2. Tests

Use `tmp_path` real files (chdir or patched path) with `os.utime` to control `st_mtime_ns`.

- [x] 2.1 Changed mtime and changed content: config replaced and `LoadDisaggregator` rebuilt
- [x] 2.2 Unchanged mtime: `_load_config` not called (assert via mock), nothing rebuilt
- [x] 2.3 Changed mtime, same content: no rebuild, mtime stored (a following slot does not parse)
- [x] 2.4 Unreadable or invalid file: last good config kept, warning logged once across two slots; then, after the file is fixed, a later slot reloads successfully (retry) and uses the new config
- [x] 2.5 Slot uses the new config after reload: `_record_with_retry` passes the saved config and new disaggregator to `record_observation_from_current_state`; a retry within a slot reuses the slot's snapshot
- [x] 2.6 Startup: `_loop`'s initial load records the mtime so the first slot does not re-parse
- [x] 2.7 Adapt or drop the PR's `_refresh_config` tests and any `_load_config` patch in the retry test accordingly

## 3. Verify

- [x] 3.1 Run the touched tests with `UV_NO_SYNC=1 uv run python -m pytest` and `./scripts/lint.sh`

# Tasks

## 1. EV debug log leak

- [x] 1.1 Remove the F50 debug block in `backend/ha_socket.py` (~L362-366) and add a test in `tests/backend/test_ha_socket.py` that a `state_changed` for an unmonitored `device_tracker.*` entity logs nothing containing it and calls no handler, while a monitored entity is still handled; verify with `UV_NO_SYNC=1 uv run python -m pytest tests/backend/test_ha_socket.py -v`

## 2. Coordinates in bundled config versions

- [x] 2.1 Add `round_coordinates` to `_redact_node` in `backend/core/redaction.py`, pass it from `redact_config` and `_mask_blob`, and update docstrings of `_redact_node` and `mask_config_versions`; verify existing redaction tests still pass
- [x] 2.2 Add tests in `tests/core/test_redaction.py` (blob with `latitude: 55.123` rounds to 55.1, already-rounded blob unchanged byte for byte, URLs in blobs not rewritten) and in `tests/api/test_diagnostics_export.py` (bundle copy rounded, live DB and raw snapshot exact); verify with `UV_NO_SYNC=1 uv run python -m pytest tests/core/test_redaction.py tests/api/test_diagnostics_export.py -v`

## 3. Final checks

- [x] 3.1 Run `./scripts/lint.sh` and `openspec validate github-6-privacy --strict`; both pass

## Workflow follow-up

- Archive the change after review so `openspec/specs/` is updated (BACKLOG.md entries are handled by the maintainer).

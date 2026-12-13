## 1. Fix

- [x] 1.1 In `executor/engine.py`, add a helper that reads a slot's primary key, then legacy key, and returns the default (50) only when the value is missing, `None` or not parseable; keep a real 0
- [x] 1.2 Use the helper in `_parse_slot_plan` for `soc_target` (`soc_target_percent` / `soc_target`) and `soc_projected` (`projected_soc_percent` / `soc_projected`), removing both `or 50`

## 2. Tests

- [x] 2.1 In `tests/executor/test_executor_engine.py`, test that a slot with `soc_target_percent` 0 parses to `soc_target` 0, and `projected_soc_percent` 0 to `soc_projected` 0
- [x] 2.2 Test that missing, `None` and unparseable values still give 50, and that the legacy `soc_target` / `soc_projected` keys are honoured (including 0)
- [x] 2.3 In `tests/executor/test_executor_controller.py`, test that a discharge slot with `soc_target` 0 at 49% live SoC gives `self_consumption`, not `idle`
- [x] 2.4 Run the affected tests with `UV_NO_SYNC=1 uv run python -m pytest tests/executor/test_executor_engine.py tests/executor/test_executor_controller.py -v` and `./scripts/lint.sh`

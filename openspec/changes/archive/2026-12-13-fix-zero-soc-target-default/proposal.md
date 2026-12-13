## Why

A planned SoC target of 0% (battery `min_soc_percent` 0) reaches the executor as 50%, because `_parse_slot_plan` uses `int(... or 50)` and 0 is falsy. Discharge slots whose target is the 0% floor then go idle as soon as live SoC is at or below 50%, which on Sungrow writes a max discharge power of 10 W while the plan says several kW of discharge. This affects every inverter configured with a min SoC of 0%. Refs #6.

## What Changes

- `executor/engine.py` `_parse_slot_plan`: apply the 50 default for `soc_target` and `soc_projected` only when the value is missing, `None` or not parseable; a real 0 is kept.
- Add tests: a 0% target slot reaches the controller as 0; a discharge slot at 49% live SoC with target 0 yields `self_consumption`, not `idle`; missing values still fall back to 50; same for projected 0.
- No controller, config, schema or UI changes.

## Capabilities

### New Capabilities

### Modified Capabilities
- `executor`: slot parsing preserves a planned SoC target and projected SoC of 0.

## Impact

- Code: `executor/engine.py` (`_parse_slot_plan`), tests in `tests/executor/`.
- Behaviour: users with min SoC 0% get discharge slots executed down to 0% instead of idling at 50%. Users with min SoC above 0 are unaffected.

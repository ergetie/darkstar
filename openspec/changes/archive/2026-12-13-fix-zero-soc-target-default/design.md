## Context

`_parse_slot_plan` (`executor/engine.py`, ~line 2904) computes `int(slot_data.get("soc_target_percent", slot_data.get("soc_target", 50)) or 50)`. The `or 50` turns a real 0 into 50. The controller's discharge branch `elif live_soc <= slot.soc_target:` (`executor/controller.py`, ~line 293) then idles the slot once live SoC is at or below 50%. The next line has the same pattern for `soc_projected`. Verified against current code.

## Goals / Non-Goals

**Goals:** keep a real 0 for `soc_target` and `soc_projected`; keep the existing default of 50 for missing values.
**Non-Goals:** changing controller logic, the default value, or the planner.

## Decisions

- Add a small module-level or private helper in `engine.py` that returns the first present, non-None value of the primary and legacy key and converts it with `int(float(v))`; on missing, `None` or `ValueError`/`TypeError` it returns the default 50. Use it for both fields. Rationale: one rule for both fields, and unparseable values keep falling back instead of raising (the old `int()` on a bad string would raise; falling back is the stated requirement).
- Primary key wins when present and not None, else the legacy key, else the default. A `None` in the primary key falls through to the legacy key.
- No change in the controller: with the correct 0 it already yields `self_consumption` for 49% live SoC.

## Audit of other falsy-zero `or <default>` sites in `executor/`

Searched `executor/*.py` for `or <default>` on SoC/percent fields.

- `engine.py` `soc_target`, `soc_projected` (lines ~2904-2906): **included**, 0 is valid (min SoC 0%).
- `engine.py` kW/kWh fields in `_parse_slot_plan` (`battery_charge_kw ... or 0.0`): excluded, the default is 0.0, so the idiom is harmless.
- `history.py` ~421-422 `int(row[4] or 0)` for `soc_target_percent`/`projected_soc_percent`: excluded, default is 0, so None to 0 is correct and 0 stays 0.
- `controller.py` ~191 `actions.get("soc_target", 10)` and `override.py` `soc_target: int = 50`: excluded, no `or`; a 0 is kept.
- `engine.py` min SoC reads (`battery_cfg.get("min_soc_percent", 10.0)`, ~890 and ~1874): excluded, no `or`; 0 is kept.
- `protection_history.py` `fuse_safety_percent or 0.0`, `load_balancer.py` `fuse_safety_percent or 100.0`: excluded, a fuse safety percent of 0 is not a legitimate value (division guard), and it is not a SoC field.
- Other `or 1` / `or 0` sites (phases, setpoints, counts): excluded, not percent fields where 0 differs from the default.

## Risks / Trade-offs

- Slots previously masked at 50 now use the real target. This is the intended fix; users on min SoC above 0 see no change.

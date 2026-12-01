# Design

## Context

- `backend/ha_socket.py:362-366`: a debug log fires for any event whose entity id contains "ev", before the `entity_id in self.monitored_entities` check at line 368. It sees the full unfiltered HA stream.
- `backend/core/redaction.py`: `_redact_node(full=...)` ties coordinate rounding (and `redact_text` on strings) to `full=True`. `_mask_blob` (line ~265) uses `full=False`, so only the secret rule applies to stored config versions. The earlier decision to leave coordinates there (diagnostics-redaction D6) is reversed after #6.

## Goals / Non-Goals

**Goals:** no unmonitored entity in logs; no exact coordinates in the bundled DB copy.

**Non-Goals:** applying `redact_text` (URL/IP masking) to stored versions; redacting other tables; changing the live DB or raw snapshot; adding a replacement EV diagnostic log.

## Decisions

1. **Delete the F50 log instead of restricting it.** Monitored entities are handled in `_handle_state_change`, which already has its own logging. A restricted copy would duplicate it. Alternative (filter to `monitored_entities`) rejected as redundant. Unused `new_state` stays in use by the handler call.
2. **Split coordinate rounding from `full` in `_redact_node`.** Add a keyword `round_coordinates: bool` (callers: `redact_config` passes True, `_mask_blob` passes True, with `full` still gating `redact_text`). Alternative: switch `_mask_blob` to `full=True` was rejected because it would also rewrite URLs/hosts in history versions, a wider change than requested. Rounding stays the same rule (floats only, key in `_COORDINATE_KEYS`, no-op when already one decimal) so unchanged blobs are still returned byte for byte.
3. **Snapshot copy only** is preserved: `mask_config_versions` already runs only on the copy; update its docstring and `_redact_node` docstring.

## Risks / Trade-offs


- Rounded coordinates in the bundle copy cannot be restored from it → intended; the raw snapshot download remains the backup.

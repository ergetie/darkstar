## Context

`RecorderService._loop()` sets `self._config` and `self._disaggregator` once. `record_observation_from_current_state(config, disaggregator)` receives them per call. PR #10 re-parses `config.yaml` before every slot (`_refresh_config`). `RecorderService._load_config()` already swallows read and YAML errors and returns `{}`.

Existing mtime precedents: `LearningEngine.reload_config_if_changed` (`backend/learning/engine.py`) keeps `_config_mtime` and re-parses only when it changes; `get_sensor_unit_overrides` in `backend/core/ha_client.py` caches by `st_mtime_ns`.

## Goals / Non-Goals

**Goals:** recorder follows changed settings (UI save or hand edit) from the next slot; no mixed config within a slot; a broken file never stops recording and is retried automatically; no log spam.
**Non-Goals:** changing the save endpoint; reloading mid-slot; changing what the recorder records.

## Decisions

1. **Poll mtime at slot start instead of a save hook.** The maintainer chose an mtime check over notifying the recorder from the save endpoint because it: covers hand edits of `config.yaml` as well as UI saves; has built-in retry (a failed parse leaves the mtime unrecorded, so the next slot tries again); and adds no coupling between the config router and the recorder. `LearningEngine` already works this way, so it is the established precedent. The cost is one `stat()` per 15 min slot.
2. **`reload_config_if_changed()` is a synchronous method on `RecorderService`**, called in `_record_with_retry` right after the initial 5 s sleep. It `stat()`s `Path("config.yaml")` and compares `st_mtime_ns` (integer, no float rounding; as in `ha_client`) with `self._config_mtime_ns`. Equal: return without parsing (`_load_config` not called).
3. **Success path.** Different mtime and `_load_config()` returns a non-empty dict: store the new mtime. If the dict differs from `self._config`, replace `_config`, rebuild `LoadDisaggregator`, log info. If equal (touched file, same content), only store the mtime.
4. **Failure path.** A stat error, or a read/YAML error, empty or non-mapping content from the private `_read_config()` (which raises; the startup `_load_config()` wraps it and logs errors as before): keep the last good config and disaggregator, do not store the new mtime. Warn only when the failing mtime differs from `self._failed_mtime_ns` (then record it), so a persistently broken file warns once, not every slot. The warning includes the error reason. A later successful parse stores the mtime and clears the failed marker. If stat fails, no mtime is available; warn once via a distinct marker (`None` failed key) rather than every slot.
5. **Read the mtime before parsing.** Capturing `st_mtime_ns` first and storing that value on success means a write landing during the parse leaves a different mtime on disk, so the next slot re-parses it.
6. **Startup load records the mtime.** `_loop` captures `st_mtime_ns` before its `_load_config()` so the first slot does not redundantly re-parse. If startup load is empty, the mtime is not stored, so the first slot retries.
7. **Slot snapshot.** After the reload check, `_record_with_retry` reads `config = self._config` and `disaggregator = self._disaggregator` once and passes those locals to every attempt, including retries after their 3 s waits. A reload can only happen at the next slot start, so mixing is structurally excluded; the snapshot makes this explicit and robust.
8. **No lock needed.** The recorder loop is a single asyncio task and the reload has no awaits.

## Risks / Trade-offs

- A change applies at the next slot start (up to 15 min after saving), not immediately. Accepted: recording is per slot anyway.
- mtime granularity or clock oddities could miss an edit that keeps the same `st_mtime_ns`; with ns resolution and a changed file this is negligible.
- A file restored with an older mtime still differs from the stored one, so it is picked up.
- Synchronous `stat()` and small YAML read on the event loop: sub-millisecond, same as other reload paths.

## Open Questions

None blocking.

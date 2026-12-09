"""Persistence of the fuse heat model across restarts (runtime JSON under data/)."""

import json
import logging
from collections.abc import Mapping
from datetime import datetime
from pathlib import Path
from typing import Any, cast

from backend.core.atomic_json import write_json_atomic

from .fuse_model import FuseHeatModel

logger = logging.getLogger(__name__)

STATE_VERSION = 2
LEGACY_STATE_VERSION = 1
# The single-point (version 1) file restores into the point the boot migration creates.
LEGACY_POINT_ID = "main"
DEFAULT_PATH = Path("data") / "fuse_heat_state.json"
WRITE_INTERVAL_S = 30.0


class FuseHeatStore:
    """Loads heat of every point on startup and saves it rate-limited; never raises into a tick."""

    def __init__(
        self, path: str | Path = DEFAULT_PATH, write_interval_s: float = WRITE_INTERVAL_S
    ) -> None:
        self._path = Path(path)
        self._write_interval_s = write_interval_s
        self._last_write_at: datetime | None = None
        self._last_written: tuple[object, ...] | None = None
        self._failure: str | None = None

    def load(self, models: Mapping[str, FuseHeatModel], now: datetime) -> None:
        """Restore each point's heat cooled for the elapsed time.

        A point whose own signature is missing or differs starts at 0 with one
        log line; other points are unaffected.
        """
        try:
            raw: object = json.loads(self._path.read_text(encoding="utf-8"))
            if not isinstance(raw, dict):
                raise ValueError("not a state object")
            state = cast("dict[str, Any]", raw)
            version = state.get("version")
            if version == LEGACY_STATE_VERSION:
                saved: dict[str, Any] = {LEGACY_POINT_ID: state}
            elif version == STATE_VERSION and isinstance(state.get("points"), dict):
                saved = cast("dict[str, Any]", state["points"])
            else:
                raise ValueError("unsupported state version")
        except FileNotFoundError:
            logger.info("Fuse heat state: no saved state, starting at 0")
            return
        except (OSError, ValueError) as exc:
            logger.warning("Fuse heat state ignored, starting at 0: %s", exc)
            return
        for point_id, model in models.items():
            entry = saved.get(point_id)
            if not isinstance(entry, dict):
                logger.info("Fuse heat state: no saved state for point %s, starting at 0", point_id)
                continue
            try:
                model.restore(cast("dict[str, Any]", entry), now)
            except ValueError as exc:
                logger.warning(
                    "Fuse heat state for point %s ignored, starting at 0: %s", point_id, exc
                )

    def save(
        self, models: Mapping[str, FuseHeatModel], now: datetime, *, force: bool = False
    ) -> None:
        """Write when due: every 30 s while heat is non-zero or changed, at once if forced.

        Points no longer configured are dropped by the write.
        """
        snapshots = {point_id: model.snapshot() for point_id, model in models.items()}
        key = tuple(
            (
                point_id,
                json.dumps(snapshot["signature"]),
                tuple((p, entry["heat"]) for p, entry in snapshot["phases"].items()),
            )
            for point_id, snapshot in snapshots.items()
        )
        heat_present = any(
            entry["heat"] > 0
            for snapshot in snapshots.values()
            for entry in snapshot["phases"].values()
        )
        if not force:
            if not heat_present and key == self._last_written:
                return
            if (
                self._last_write_at is not None
                and (now - self._last_write_at).total_seconds() < self._write_interval_s
            ):
                return
        try:
            write_json_atomic(self._path, {"version": STATE_VERSION, "points": snapshots})
        except (OSError, TypeError, ValueError) as exc:
            cause = f"{type(exc).__name__}: {exc}"
            if cause != self._failure:
                logger.warning("Fuse heat state not saved: %s", cause)
            self._failure = cause
            self._last_write_at = now
            return
        self._failure = None
        self._last_write_at = now
        self._last_written = key

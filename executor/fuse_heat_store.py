"""Persistence of the fuse heat model across restarts (runtime JSON under data/)."""

import json
import logging
from datetime import datetime
from pathlib import Path
from typing import Any, cast

from backend.core.atomic_json import write_json_atomic

from .fuse_model import FuseHeatModel

logger = logging.getLogger(__name__)

STATE_VERSION = 1
DEFAULT_PATH = Path("data") / "fuse_heat_state.json"
WRITE_INTERVAL_S = 30.0


class FuseHeatStore:
    """Loads heat on startup and saves it rate-limited; never raises into a tick."""

    def __init__(
        self, path: str | Path = DEFAULT_PATH, write_interval_s: float = WRITE_INTERVAL_S
    ) -> None:
        self._path = Path(path)
        self._write_interval_s = write_interval_s
        self._last_write_at: datetime | None = None
        self._last_written: tuple[object, ...] | None = None
        self._failure: str | None = None

    def load(self, model: FuseHeatModel, now: datetime) -> None:
        """Restore heat cooled for the elapsed time; otherwise start at 0 with one log line."""
        try:
            raw: object = json.loads(self._path.read_text(encoding="utf-8"))
            if not isinstance(raw, dict):
                raise ValueError("not a state object")
            state = cast("dict[str, Any]", raw)
            if state.get("version") != STATE_VERSION:
                raise ValueError("unsupported state version")
            model.restore(state, now)
        except FileNotFoundError:
            logger.info("Fuse heat state: no saved state, starting at 0")
        except (OSError, ValueError) as exc:
            logger.warning("Fuse heat state ignored, starting at 0: %s", exc)

    def save(self, model: FuseHeatModel, now: datetime, *, force: bool = False) -> None:
        """Write when due: every 30 s while heat is non-zero or changed, at once if forced."""
        snapshot = model.snapshot()
        key = (
            json.dumps(snapshot["signature"]),
            tuple((p, entry["heat"]) for p, entry in snapshot["phases"].items()),
        )
        heat_present = any(entry["heat"] > 0 for entry in snapshot["phases"].values())
        if not force:
            if not heat_present and key == self._last_written:
                return
            if (
                self._last_write_at is not None
                and (now - self._last_write_at).total_seconds() < self._write_interval_s
            ):
                return
        try:
            write_json_atomic(self._path, {"version": STATE_VERSION, **snapshot})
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

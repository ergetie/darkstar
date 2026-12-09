"""Per-minute history of protection point current and fuse heat.

The balancer status of every tick is accumulated per point and minute (mean and
peak of the fresh readings, heat at the last tick, relief and stale flags) and a
finished minute is written as one row of `protection_point_samples`. A minute
without a fresh reading stores nulls, never zeros. Nothing here may disturb the
executor tick: failures are logged once per cause.
"""

import logging
import math
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any

from sqlalchemy import select

from backend.learning.models import ProtectionPointSample

if TYPE_CHECKING:
    from .history import ExecutionHistory
    from .load_balancer import LoadBalancerStatus, PointStatus

logger = logging.getLogger(__name__)

PHASES = (1, 2, 3)
# Time-series buckets returned per point by the history API (about).
TARGET_BUCKETS = 600
MAX_HISTORY_HOURS = 336


def _minute_start(moment: datetime) -> str:
    """UTC ISO text of the minute start (the primary-key and prune format)."""
    return moment.astimezone(UTC).replace(second=0, microsecond=0).isoformat()


@dataclass
class _Minute:
    """Accumulator of one point's ticks within one minute."""

    sampled_at: str
    sums: dict[int, float] = field(default_factory=lambda: dict.fromkeys(PHASES, 0.0))
    counts: dict[int, int] = field(default_factory=lambda: dict.fromkeys(PHASES, 0))
    peaks: dict[int, float] = field(default_factory=lambda: {})
    heat: dict[int, float] = field(default_factory=lambda: {})
    rating_a: float = 0.0
    safety_percent: float = 0.0
    relief_active: bool = False
    relief_max_a: float | None = None
    stale: bool = False

    def add(self, point: "PointStatus") -> None:
        for phase in PHASES:
            if phase in point.stale_phases or phase not in point.phase_current_a:
                continue
            value = point.phase_current_a[phase]
            self.sums[phase] += value
            self.counts[phase] += 1
            self.peaks[phase] = max(self.peaks.get(phase, value), value)
        for phase, percent in point.phase_heat_percent.items():
            self.heat[phase] = percent
        self.rating_a = float(point.rating_a or 0)
        self.safety_percent = float(point.fuse_safety_percent or 0.0)
        if point.relief_active:
            self.relief_active = True
            self.relief_max_a = max(self.relief_max_a or 0.0, point.relief_a)
        if point.stale:
            self.stale = True

    def row(self, point_id: str) -> ProtectionPointSample:
        def mean(phase: int) -> float | None:
            return self.sums[phase] / self.counts[phase] if self.counts[phase] else None

        return ProtectionPointSample(
            sampled_at=self.sampled_at,
            point_id=point_id,
            current_l1_a=mean(1),
            current_l2_a=mean(2),
            current_l3_a=mean(3),
            peak_l1_a=self.peaks.get(1),
            peak_l2_a=self.peaks.get(2),
            peak_l3_a=self.peaks.get(3),
            heat_l1_pct=self.heat.get(1),
            heat_l2_pct=self.heat.get(2),
            heat_l3_pct=self.heat.get(3),
            rating_a=self.rating_a,
            safety_percent=self.safety_percent,
            relief_active=int(self.relief_active),
            relief_max_a=self.relief_max_a,
            stale=int(self.stale),
        )


class ProtectionHistoryRecorder:
    """Accumulates balancer status per minute and writes finished minutes."""

    def __init__(self, history: "ExecutionHistory", interval_seconds: float = 60.0) -> None:
        self._history = history
        self._interval_seconds = interval_seconds
        self._minutes: dict[str, _Minute] = {}
        self._failure: str | None = None

    def set_interval(self, interval_seconds: float) -> None:
        self._interval_seconds = interval_seconds

    def record(self, now: datetime, status: "LoadBalancerStatus | None") -> None:
        """Feed one tick's status; never raises."""
        try:
            self._record(now, status)
        except Exception as exc:
            self._log_failure(exc)

    def _record(self, now: datetime, status: "LoadBalancerStatus | None") -> None:
        if status is None or not status.enabled or not status.points:
            # Disabled: nothing is sampled; a half-finished minute is dropped.
            self._minutes.clear()
            return
        minute = _minute_start(now)
        finished: list[ProtectionPointSample] = []
        current_ids = {p.id for p in status.points}
        for point_id in list(self._minutes):
            if point_id not in current_ids or self._minutes[point_id].sampled_at != minute:
                finished.append(self._minutes.pop(point_id).row(point_id))
        for point in status.points:
            self._minutes.setdefault(point.id, _Minute(minute)).add(point)
        if self._interval_seconds > 60:
            # A tick slower than a minute is its own sample.
            finished.extend(acc.row(pid) for pid, acc in self._minutes.items())
            self._minutes.clear()
        if finished:
            self._write(finished)

    def _write(self, rows: list[ProtectionPointSample]) -> None:
        try:
            with self._history.Session() as session:
                for row in rows:
                    session.merge(row)
                session.commit()
            self._failure = None
        except Exception as exc:
            self._log_failure(exc)

    def _log_failure(self, exc: Exception) -> None:
        cause = f"{type(exc).__name__}: {exc}"
        if cause != self._failure:
            logger.warning("Protection point history not written: %s", cause)
        self._failure = cause


def _opt(value: float | None, ndigits: int = 2) -> float | None:
    return None if value is None else round(value, ndigits)


def read_history(
    history: "ExecutionHistory",
    *,
    hours: int,
    point_id: str | None,
    now: datetime,
    configured: dict[str, dict[str, Any]],
) -> list[dict[str, Any]]:
    """Bucketed history per point for the last `hours` (empty list when none).

    Buckets are ceil(range / TARGET_BUCKETS) minutes wide: mean current, maximum
    peak, maximum heat per phase; any relief (with its largest amount) and any
    stale; None where a bucket has no fresh data. `configured` maps each current point id to its `name`,
    `rating_a` and `safety_percent`; a point only found in the data (removed
    from the configuration) is named by its id.
    """
    since = now.astimezone(UTC) - timedelta(hours=hours)
    bucket_minutes = max(1, math.ceil(hours * 60 / TARGET_BUCKETS))
    with history.Session() as session:
        query = select(ProtectionPointSample).where(
            ProtectionPointSample.sampled_at >= since.replace(second=0, microsecond=0).isoformat()
        )
        if point_id is not None:
            query = query.where(ProtectionPointSample.point_id == point_id)
        rows = session.execute(query.order_by(ProtectionPointSample.sampled_at)).scalars().all()
        rows = list(rows)

    by_point: dict[str, list[ProtectionPointSample]] = {}
    for row in rows:
        by_point.setdefault(row.point_id, []).append(row)
    point_ids = list(configured) if point_id is None else [point_id]
    for known in by_point:
        if known not in point_ids:
            point_ids.append(known)
    if point_id is not None and point_id not in configured and point_id not in by_point:
        return []

    origin = since.replace(second=0, microsecond=0)
    result: list[dict[str, Any]] = []
    for pid in point_ids:
        point_rows = by_point.get(pid, [])
        buckets: dict[int, list[ProtectionPointSample]] = {}
        for row in point_rows:
            moment = datetime.fromisoformat(row.sampled_at)
            index = int((moment - origin).total_seconds() // 60) // bucket_minutes
            buckets.setdefault(index, []).append(row)
        samples: list[dict[str, Any]] = []
        for index in sorted(buckets):
            group = buckets[index]
            at = origin + timedelta(minutes=index * bucket_minutes)
            entry: dict[str, Any] = {
                "t": at.isoformat(),
                "relief": any(r.relief_active for r in group),
                "stale": any(r.stale for r in group),
                "relief_max_a": _opt(
                    max((r.relief_max_a for r in group if r.relief_max_a is not None), default=None)
                ),
            }
            for phase in PHASES:
                means = [v for r in group if (v := getattr(r, f"current_l{phase}_a")) is not None]
                peaks = [v for r in group if (v := getattr(r, f"peak_l{phase}_a")) is not None]
                heats = [v for r in group if (v := getattr(r, f"heat_l{phase}_pct")) is not None]
                entry[f"current_l{phase}_a"] = _opt(sum(means) / len(means)) if means else None
                entry[f"peak_l{phase}_a"] = _opt(max(peaks)) if peaks else None
                entry[f"heat_l{phase}_pct"] = _opt(max(heats), 1) if heats else None
            samples.append(entry)
        latest = point_rows[-1] if point_rows else None
        current = configured.get(pid, {})
        result.append(
            {
                "id": pid,
                "name": current.get("name") or pid,
                "configured": pid in configured,
                "rating_a": latest.rating_a if latest else current.get("rating_a"),
                "safety_percent": latest.safety_percent
                if latest
                else current.get("safety_percent"),
                "bucket_minutes": bucket_minutes,
                "samples": samples,
            }
        )
    return result

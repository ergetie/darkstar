"""Per-phase time-current fuse approximation (no I/O; persistence lives elsewhere).

Hager SE_TECHAPP_28-04-2015_31_DVB.pdf (Typ C, fastest band edge)
and SE_TECHAPP_28-04-2015_21_SMAELTSAEKRINGAR.pdf (Diazed gG).
Points read from graphs, approximately +/-30%; these are not certified curves.
"""

import json
import math
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime
from itertools import pairwise
from typing import Any, Literal

from .config import ProtectionPointConfig

# Assumptions: 1.13x exactly one hour (graph: no trip for >=1 h), and
# 5x exactly 0.1 s to interpolate the instantaneous region.
TYP_C_POINTS = (
    (1.13, 3600.0),
    (1.2, 3600.0),
    (1.3, 1200.0),
    (1.5, 300.0),
    (2.0, 30.0),
    (3.0, 4.0),
    (5.0, 0.1),
)
# Assumptions: 1.25x exactly four hours (graph: never); extrapolate above
# 4x using the last log-log segment. Custom curves use the same extension.
DIAZED_GG_POINTS = ((1.25, 14400.0), (1.6, 3600.0), (1.8, 900.0), (2.5, 100.0), (4.0, 10.0))


def fit_cooling_tau_s(points: Iterable[tuple[float, float]]) -> float:
    """Slowest first-order time constant fitted to the curve points above the first anchor.

    Each point (k, t) with k > k0 gives tau_k = t / ln(k^2 / (k^2 - k0^2)); the
    maximum is the most conservative (slowest cooling). 0 when no point is above k0.
    """
    points = tuple(points)
    k0 = points[0][0]
    return max(
        (t / math.log(k * k / (k * k - k0 * k0)) for k, t in points if k > k0),
        default=0.0,
    )


# Floor for every curve: a custom curve with few close points can fit a tiny tau.
TAU_FLOOR_S = fit_cooling_tau_s(TYP_C_POINTS)
# Unknown time (gaps, stale readings, restarts) cools as if the phase ran at the
# rating; never as 0 A, never held.
ASSUMED_MULTIPLE = 1.0


FuseHeatState = Literal["heating", "cooling", "holding", "cold", "stale", "unavailable"]


@dataclass(frozen=True)
class Relief:
    """Amperes to give way; urgent bypasses the hold for unmeasured relief."""

    amount_a: float = 0.0
    urgent: bool = False


def trip_time_s(
    multiple: float,
    points: tuple[tuple[float, float], ...] = TYP_C_POINTS,
    *,
    instantaneous: bool = True,
) -> float:
    """Log-log interpolation, no timed heating below the first anchor."""
    for anchor, seconds in points:
        if multiple == anchor:
            return seconds
    if multiple < points[0][0]:
        return math.inf
    if instantaneous and multiple >= points[-1][0]:
        return points[-1][1]
    lo, hi = points[-2:]
    for left, right in pairwise(points):
        if multiple <= right[0]:
            lo, hi = left, right
            break
    slope = math.log(hi[1] / lo[1]) / math.log(hi[0] / lo[0])
    return lo[1] * (multiple / lo[0]) ** slope


class FuseHeatModel:
    """Heat is a trip-time fraction, integrated once per phase per tick."""

    def __init__(
        self,
        point: ProtectionPointConfig,
        interval_seconds: float = 300,
        target_margin_percent: float = 85.0,
    ):
        self._signature: tuple[object, ...] | None = None
        self.reset()
        self.configure(point, interval_seconds, target_margin_percent)

    def reset(self) -> None:
        self._heat: dict[int, float] = {}
        self._at: dict[int, datetime] = {}
        self._stale: set[int] = set()
        self._heat_state: dict[int, FuseHeatState] = {}
        self._relief_called: dict[int, bool] = {}

    def configure(
        self,
        point: ProtectionPointConfig,
        interval_seconds: float,
        target_margin_percent: float | None = None,
    ) -> None:
        """Apply the point's curve; only a change of preset, rating or custom points resets heat."""
        custom = tuple((p.overload_percent / 100, p.time_s) for p in point.fuse_custom_points)
        signature = (
            point.fuse_preset,
            point.rating_a,
            custom if point.fuse_preset == "custom" else None,
        )
        if signature != self._signature:
            self.reset()
            self._signature = signature
        self.point = point
        if target_margin_percent is not None:
            self.target_margin_percent = target_margin_percent
        self.interval_seconds = interval_seconds
        self.points = (
            custom
            if point.fuse_preset == "custom"
            else DIAZED_GG_POINTS
            if point.fuse_preset == "diazed_gg"
            else TYP_C_POINTS
        )
        self.first_anchor = self.points[0][0]
        self.tau_s = max(TAU_FLOOR_S, fit_cooling_tau_s(self.points))

    @property
    def safety_percent(self) -> float:
        return self.point.effective_safety_percent

    def heat(self, phase: int) -> float:
        return self._heat.get(phase, 0.0)

    def heat_state(self, phase: int) -> FuseHeatState:
        """State of the last model evaluation; never infer movement from current."""
        return self._heat_state.get(phase, "unavailable")

    def increase_allowed(self, phases: Iterable[int]) -> bool:
        """Whether loads on these phases may be increased in this tick.

        Not while the trigger calls for relief on one of them, while heat rose
        in the tick, or while a reading is stale or unavailable.
        """
        return all(
            not self._relief_called.get(p, False)
            and self.heat_state(p) not in ("heating", "stale", "unavailable")
            for p in phases
        )

    def _cool(self, heat: float, elapsed_s: float, multiple: float) -> float:
        """Exact exponential decay at rate (1 - (m/k0)^2) / tau, for m below k0."""
        ratio = max(0.0, multiple) / self.first_anchor
        return heat * math.exp(-elapsed_s * (1.0 - ratio * ratio) / self.tau_s)

    def _signature_json(self) -> list[Any]:
        return json.loads(json.dumps(self._signature))

    def snapshot(self) -> dict[str, Any]:
        """JSON-compatible heat state to persist (curve signature and per-phase heat)."""
        return {
            "signature": self._signature_json(),
            "phases": {
                str(p): {"heat": heat, "at": self._at[p].isoformat()}
                for p, heat in sorted(self._heat.items())
                if p in self._at
            },
        }

    def restore(self, snapshot: dict[str, Any], now: datetime) -> None:
        """Load a snapshot taken under the same curve, cooled for the elapsed time.

        Raises ValueError for a mismatching signature or malformed content;
        the model is left untouched then.
        """
        if snapshot.get("signature") != self._signature_json():
            raise ValueError("curve signature differs")
        heat: dict[int, float] = {}
        try:
            for key, entry in snapshot["phases"].items():
                saved_heat = float(entry["heat"])
                if not math.isfinite(saved_heat) or saved_heat < 0:
                    raise ValueError("invalid heat")
                elapsed = max(0.0, (now - datetime.fromisoformat(entry["at"])).total_seconds())
                heat[int(key)] = self._cool(saved_heat, elapsed, ASSUMED_MULTIPLE)
        except (KeyError, TypeError, AttributeError) as exc:
            raise ValueError(f"malformed state: {exc}") from exc
        self.reset()
        self._heat = heat
        self._at = dict.fromkeys(heat, now)

    def relief_needed(self, phase: int, momentary_a: float, now: datetime, stale: bool) -> Relief:
        self._relief_called[phase] = False
        if stale or not math.isfinite(momentary_a):
            self._stale.add(phase)
            self._heat_state[phase] = "stale" if stale else "unavailable"
            return Relief()
        previous = self._at.get(phase)
        elapsed = 0.0 if previous is None else max(0.0, (now - previous).total_seconds())
        # Unknown time (long gap, or stale/unavailable since the last evaluation)
        # cools at the rating over the whole span; the reading is not integrated.
        gap = phase in self._stale or elapsed > max(120.0, 2 * self.interval_seconds)
        self._at[phase] = now
        self._stale.discard(phase)
        rating = self.point.rating_a
        if rating is None or rating <= 0:
            self._heat_state[phase] = "unavailable"
            return Relief()
        multiple = momentary_a / rating
        trip = trip_time_s(multiple, self.points, instantaneous=self.point.fuse_preset == "typ_c")
        previous_heat = self.heat(phase)
        heat = previous_heat
        if gap:
            heat = self._cool(heat, elapsed, ASSUMED_MULTIPLE)
        elif multiple >= self.first_anchor:
            heat += elapsed / trip
        else:
            heat = self._cool(heat, elapsed, multiple)
        self._heat[phase] = heat
        safety = self.safety_percent / 100
        urgent = trip * safety < self.interval_seconds
        amount = max(0.0, momentary_a - rating * self.target_margin_percent / 100)
        relief = Relief()
        if amount > 0 and (heat + 1e-12 >= safety or urgent):
            self._heat[phase] = max(heat, safety)
            relief = Relief(amount, urgent)
        self._relief_called[phase] = relief.amount_a > 0 or relief.urgent
        current_heat = self.heat(phase)
        if current_heat > previous_heat:
            state: FuseHeatState = "heating"
        elif current_heat < previous_heat:
            state = "cooling"
        elif current_heat == 0:
            state = "cold"
        elif self._relief_called[phase]:
            state = "holding"
        else:
            # No elapsed time: report the direction the reading would move heat.
            state = "heating" if multiple >= self.first_anchor else "cooling"
        self._heat_state[phase] = state
        return relief

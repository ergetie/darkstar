import asyncio
import json
import logging
import math
import threading
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

import websockets

from backend.core.ev_plug import (
    last_outage_minutes,
    plug_unreachable_grace_minutes,
    resolve_plug_state,
)
from backend.core.exception_text import describe_exception
from backend.core.ha_client import normalize_power_for_entity, reported_unit_of
from backend.core.power_sensors import (
    BATTERY_POWER,
    EV_POWER,
    GRID_EXPORT_POWER,
    GRID_IMPORT_POWER,
    GRID_POWER,
    LOAD_POWER,
    PV_POWER,
    WATER_POWER,
)
from backend.core.secrets import load_home_assistant_config, load_yaml
from backend.core.water_heating import active_water_heaters
from executor.config import ProtectionPointConfig, parse_load_balancing
from executor.phase_readings import parse_point_reading

logger = logging.getLogger("darkstar.ha_socket")


# Live-metric key to the power sensor path it is read from (see ``power_sensors``).
_POWER_PATH_KEYS: dict[str, str] = {
    "pv_kw": PV_POWER,
    "load_kw": LOAD_POWER,
    "grid_kw": GRID_POWER,
    "grid_import_kw": GRID_IMPORT_POWER,
    "grid_export_kw": GRID_EXPORT_POWER,
    "battery_kw": BATTERY_POWER,
}


class _HAAuthRejected(Exception):
    """Home Assistant answered the websocket auth message with something other than auth_ok."""

    def __init__(self, reply: dict[str, Any]):
        super().__init__(reply.get("type"))
        self.reply = reply


# Reconnect backoff: the first retry waits 5 s and each further failure doubles
# the wait. The cap depends on the latest failure: a rejected authentication is
# retried rarely so a bad token stays well below Home Assistant's failed-login
# IP ban threshold, while a network error (HA restarting) recovers quickly.
_RETRY_INITIAL_SECONDS = 5
_RETRY_CAP_NETWORK_SECONDS = 60
_RETRY_CAP_AUTH_SECONDS = 300
# Longest single sleep while waiting to retry, so stop() is honoured promptly.
_STOP_POLL_SECONDS = 5


# Monitored-entity keys of the protection-point phase/voltage sensors. They
# only feed the fuse phase push (see ``_handle_fuse_state``), not live_metrics keys.
_FUSE_PHASE_KEY = "fuse_phase"
_FUSE_VOLTAGE_KEY = "fuse_voltage"
_UNUSABLE_STATES = ("unknown", "unavailable")


def _fuse_safe_float(_entity: str | None, raw: Any) -> float | None:
    """Parse a sensor state as float; None when missing or unusable."""
    if raw is None or raw == "" or raw in _UNUSABLE_STATES:
        return None
    try:
        return float(raw)
    except (TypeError, ValueError):
        return None


@dataclass(frozen=True)
class _FuseConfig:
    """Protection points to push live phase currents for (replaced atomically on reload)."""

    points: tuple[ProtectionPointConfig, ...] = ()
    voltage_entities: dict[int, str] = field(default_factory=lambda: {})
    nominal_voltage_v: float = 230.0

    @property
    def phase_entities(self) -> frozenset[str]:
        return frozenset(e for p in self.points for e in p.phase_sensors if e)

    @property
    def entities(self) -> frozenset[str]:
        return self.phase_entities | frozenset(self.voltage_entities.values())


class HAWebSocketClient:
    # Class default so a client built without __init__ (tests) tracks no fuse sensors.
    _fuse_cfg: _FuseConfig = _FuseConfig()

    @staticmethod
    def _power_to_kw(
        value: float, new_state: dict[str, Any], entity_id: str, path_key: str
    ) -> float:
        """Convert a power reading to kW (NaN when unusable, sanitized by the caller)."""
        kw = normalize_power_for_entity(
            value, entity_id, reported_unit_of(new_state), path_key=path_key
        )
        return math.nan if kw is None else kw

    def __init__(self):
        logger.debug("Initializing HAWebSocketClient...")
        self._load_config()
        self.id_counter = 1
        self.inversion_flags: dict[str, bool] = {}
        self.water_heater_configs: list[dict[str, Any]] = []
        self.ev_charger_configs: list[
            dict[str, Any]
        ] = []  # Rev F64: Store EV config with index and name
        # Last on/off state of the vacation entity; None until the first value after
        # (re)connect, which is stored without a replan.
        self._vacation_on: bool | None = None
        self.latest_values: dict[
            str, Any
        ] = {}  # Must init before _get_monitored_entities (F64 writes ev_chargers here)
        # Protection-point phase push: config, last state of its sensors, last amps.
        self._fuse_cfg = _FuseConfig()
        self._fuse_states: dict[str, dict[str, Any]] = {}
        self._fuse_amps: dict[str, dict[str, float]] = {}
        self.monitored_entities = self._get_monitored_entities()
        self.running = False
        self.connected = False
        self.last_auth_error: dict[str, Any] | None = None
        self._thread: threading.Thread | None = None
        self.background_tasks: set[asyncio.Task[Any]] = set()

        # Runtime Statistics (Production Observability)
        self.stats: dict[str, Any] = {
            "connected_at": None,
            "disconnected_at": None,
            "messages_received": 0,
            "last_message_at": None,
            "events_processed": 0,
            "metrics_emitted": 0,
            "last_emit_at": None,
            "errors": [],  # Keep last 5 errors
        }

        # Early validation with logging
        if not self.token:
            logger.warning("No HA token configured - WebSocket will not connect")
        if not self.url or self.url == "/api/websocket":
            logger.warning("No HA URL configured - WebSocket will not connect")
        else:
            logger.debug(f"HA WebSocket URL: {self.url}")

    def _log_config_state(
        self, signature: tuple[str, str | None], level: int, message: str
    ) -> None:
        """Log at ``level`` when the loaded URL/token changed, else at DEBUG.

        connect() reloads the config before every attempt, so an unchanged
        result must not repeat itself in the log during a long outage.
        """
        changed = signature != getattr(self, "_config_signature", None)
        self._config_signature = signature
        logger.log(level if changed else logging.DEBUG, message)

    def _load_config(self):
        """Load HA connection parameters from secrets.yaml."""
        try:
            self.config = load_home_assistant_config()
            base_url = self.config.get("url", "")

            if not base_url:
                self._log_config_state(
                    ("", None),
                    logging.ERROR,
                    "No HA URL found in secrets.yaml - WebSocket cannot connect",
                )
                self.url = "/api/websocket"  # Invalid URL to prevent connection
                self.token = None
                return

            from backend.core.ha_registry import websocket_url

            self.url = websocket_url(base_url)

            self.token = self.config.get("token")
            signature = (base_url, self.token)

            if not self.token:
                self._log_config_state(
                    signature,
                    logging.ERROR,
                    "No HA token found in secrets.yaml - WebSocket cannot authenticate",
                )
            else:
                # Log token length for verification without exposing the actual token
                self._log_config_state(
                    signature,
                    logging.INFO,
                    f"✅ HA config loaded: URL={base_url}, token_len={len(self.token)}",
                )

        except Exception as e:
            logger.error(f"Failed to load HA configuration: {e}", exc_info=True)
            self.url = "/api/websocket"
            self.token = None

    def _get_monitored_entities(self) -> dict[str, str]:
        # Load config to map entity_id -> metric_key
        try:
            cfg: dict[str, Any] = load_yaml("config.yaml")
            sensors: dict[str, Any] = cfg.get("input_sensors", {})
            system: dict[str, Any] = cfg.get("system", {})
            meter_type = system.get("grid_meter_type", "net")

            # Map: entity_id -> key (e.g. 'sensor.inverter_battery' -> 'soc')
            mapping: dict[str, str] = {}
            if "battery_soc" in sensors:
                mapping[sensors["battery_soc"]] = "soc"
            if "pv_power" in sensors:
                mapping[sensors["pv_power"]] = "pv_kw"
            if "load_power" in sensors:
                mapping[sensors["load_power"]] = "load_kw"
            if "grid_power" in sensors and meter_type == "net":
                mapping[sensors["grid_power"]] = "grid_kw"

            # Dual Meter Support (REV // UI5)
            if meter_type == "dual":
                if "grid_import_power" in sensors:
                    mapping[sensors["grid_import_power"]] = "grid_import_kw"
                if "grid_export_power" in sensors:
                    mapping[sensors["grid_export_power"]] = "grid_export_kw"
            if "battery_power" in sensors:
                mapping[sensors["battery_power"]] = "battery_kw"

            # ARC15: Water heater sensors from water_heaters[] array
            # Default true like every other reader; the helper is empty when the flag is off.
            self.water_heater_configs: list[dict[str, Any]] = []
            used_water_sensors: set[str] = set()
            for idx, wh in enumerate(active_water_heaters(cfg)):
                wh_name = wh.get("name", f"Water Heater {idx + 1}")
                self.water_heater_configs.append({"index": idx, "name": wh_name})
                if wh.get("sensor") and wh["sensor"] not in used_water_sensors:
                    mapping[wh["sensor"]] = f"water_kw_{idx}"
                    used_water_sensors.add(wh["sensor"])

            if "vacation_mode" in sensors:
                mapping[sensors["vacation_mode"]] = "vacation_mode"

            # Rev F64: EV Charging sensors - monitor ALL enabled EV chargers with indexed keys
            if system.get("has_ev_charger", False):
                ev_chargers = cfg.get("ev_chargers", [])
                self.ev_charger_configs = []
                # Phase 7: Separate tracking per sensor type to avoid cross-type collisions
                used_power_sensors: set[str] = set()
                used_soc_sensors: set[str] = set()
                used_plug_sensors: set[str] = set()
                used_ready_by_entities: set[str] = set()
                used_target_soc_entities: set[str] = set()
                for idx, ev in enumerate(ev_chargers):
                    if ev.get("enabled", True):
                        ev_name = ev.get("name", f"EV {idx + 1}")
                        ev_id = ev.get("id", f"ev_charger_{idx}")
                        active_idx = len(self.ev_charger_configs)
                        self.ev_charger_configs.append(
                            {
                                "index": active_idx,
                                "name": ev_name,
                                "id": ev_id,
                                "plugged_in_states": ev.get("plugged_in_states"),
                            }
                        )
                        # Only map sensors that aren't already used for the same type
                        # This allows same sensor for different types (e.g., one sensor for both power and soc)
                        # but prevents duplicate mappings within the same type
                        if ev.get("sensor") and ev["sensor"] not in used_power_sensors:
                            mapping[ev["sensor"]] = f"ev_kw_{active_idx}"
                            used_power_sensors.add(ev["sensor"])
                        if ev.get("soc_sensor") and ev["soc_sensor"] not in used_soc_sensors:
                            mapping[ev["soc_sensor"]] = f"ev_soc_{active_idx}"
                            used_soc_sensors.add(ev["soc_sensor"])
                        if ev.get("plug_sensor") and ev["plug_sensor"] not in used_plug_sensors:
                            mapping[ev["plug_sensor"]] = f"ev_plug_{active_idx}"
                            used_plug_sensors.add(ev["plug_sensor"])
                        if (
                            ev.get("ha_ready_by_entity")
                            and ev["ha_ready_by_entity"] not in used_ready_by_entities
                        ):
                            mapping[ev["ha_ready_by_entity"]] = f"ev_ready_by_{active_idx}"
                            used_ready_by_entities.add(ev["ha_ready_by_entity"])
                        if (
                            ev.get("ha_target_soc_entity")
                            and ev["ha_target_soc_entity"] not in used_target_soc_entities
                        ):
                            mapping[ev["ha_target_soc_entity"]] = f"ev_target_soc_{active_idx}"
                            used_target_soc_entities.add(ev["ha_target_soc_entity"])

                # Initialize ev_chargers array upfront with configured EVs
                self.latest_values["ev_chargers"] = [
                    {
                        "id": ec.get("id"),
                        "name": ec.get("name", f"EV {i + 1}"),
                        "kw": 0.0,
                        "soc": None,
                        "plugged_in": False,
                    }
                    for i, ec in enumerate(self.ev_charger_configs)
                ]
                logger.info(
                    f"✅ Initialized {len(self.ev_charger_configs)} EV chargers for monitoring"
                )
            else:
                self.ev_charger_configs = []
                self.latest_values.pop("ev_chargers", None)

            self._configure_fuse_phases(cfg, mapping)

            # Store inversion flags for efficient lookup in _handle_state_change
            self.inversion_flags = {
                "grid_kw": sensors.get("grid_power_inverted", False),
                "battery_kw": sensors.get("battery_power_inverted", False),
            }

            if not mapping:
                logger.warning(
                    "⚠️ No entities configured for HA WebSocket monitoring - check input_sensors in config.yaml"
                )
            else:
                logger.info(
                    f"✅ HA WebSocket monitoring {len(mapping)} entities: {list(mapping.keys())}"
                )
            return mapping
        except Exception as e:
            logger.error(f"Failed to load monitored entities: {e}", exc_info=True)
            return {}

    async def _interruptible_sleep(self, seconds: float) -> None:
        """Sleep up to ``seconds`` but return soon after ``stop()`` is called."""
        remaining = float(seconds)
        while remaining > 0 and self.running:
            step = min(remaining, _STOP_POLL_SECONDS)
            await asyncio.sleep(step)
            remaining -= step

    def _record_auth_rejection(self, auth_result: dict[str, Any]) -> None:
        """Remember the latest auth failure (reply type/message only, never the token)."""
        first_of_streak = self.last_auth_error is None
        self.last_auth_error = {
            "type": str(auth_result.get("type")),
            "message": str(auth_result.get("message", ""))[:200],
            "at": datetime.now(UTC).isoformat(),
        }
        log = logger.error if first_of_streak else logger.warning
        log(
            "HA WebSocket authentication rejected (type=%s, message=%s) - will retry",
            self.last_auth_error["type"],
            self.last_auth_error["message"],
        )

    async def connect(self):
        retry_delay = _RETRY_INITIAL_SECONDS
        while self.running:
            # Credentials are re-read on every attempt so a corrected token or a
            # refreshed Supervisor token is used without a restart.
            self._load_config()
            self._vacation_on = None
            retry_cap = _RETRY_CAP_NETWORK_SECONDS
            try:
                # Increase max_size to 10MB to handle large HA get_states responses (Rev U3)
                async with websockets.connect(self.url, max_size=10485760) as ws:
                    logger.info(f"Connected to HA WebSocket: {self.url}")

                    # Authenticate
                    await ws.recv()  # Expect "auth_required"

                    await ws.send(json.dumps({"type": "auth", "access_token": self.token}))
                    auth_response = await ws.recv()
                    auth_result = json.loads(auth_response)

                    if auth_result.get("type") != "auth_ok":
                        raise _HAAuthRejected(auth_result)

                    logger.info("HA Authenticated")
                    self.connected = True
                    self.last_auth_error = None
                    retry_delay = _RETRY_INITIAL_SECONDS

                    # Subscribe to state_changed
                    sub_id = self.id_counter
                    self.id_counter += 1
                    await ws.send(
                        json.dumps(
                            {
                                "id": sub_id,
                                "type": "subscribe_events",
                                "event_type": "state_changed",
                            }
                        )
                    )

                    # Get initial states (Rev U2)
                    states_id = self.id_counter
                    self.id_counter += 1
                    await ws.send(json.dumps({"id": states_id, "type": "get_states"}))

                    # Listen loop
                    logger.debug("DIAG: Entering listen loop")
                    self.stats["connected_at"] = datetime.now(UTC).isoformat()
                    self.stats["disconnected_at"] = None
                    rx_count = 0

                    while self.running:
                        msg = await ws.recv()
                        rx_count += 1
                        self.stats["messages_received"] += 1
                        self.stats["last_message_at"] = datetime.now(UTC).isoformat()

                        data = json.loads(msg)

                        # DIAG(Prob): Log first 5 messages to verify data flow
                        if rx_count <= 5:
                            logger.debug(
                                f"DIAG: WebSocket RX type={data.get('type')} id={data.get('id')} event={data.get('event', {}).get('event_type')}"
                            )

                        # Handle the get_states response
                        if data.get("id") == states_id and data.get("type") == "result":
                            logger.debug(
                                "DIAG: Received get_states result - processing initial states"
                            )
                            results = data.get("result", [])
                            for state in results:
                                entity_id = state.get("entity_id")
                                if entity_id in self.monitored_entities:
                                    self._handle_state_change(entity_id, state)

                            # Run startup synchronization for EV schedules
                            self._sync_ev_schedules_on_startup(results)

                            # Rev F64: Emit initial ev_chargers array after all states processed
                            if self.ev_charger_configs:
                                from backend.events import emit_live_metrics

                                # Initialize ev_chargers if not already done
                                ev_chargers: list[dict[str, Any]] = self.latest_values.get(
                                    "ev_chargers", []
                                )
                                if not ev_chargers:
                                    self.latest_values["ev_chargers"] = ev_chargers = []
                                while len(ev_chargers) < len(self.ev_charger_configs):
                                    ev_chargers.append(
                                        {
                                            "id": self.ev_charger_configs[len(ev_chargers)].get(
                                                "id"
                                            ),
                                            "name": self.ev_charger_configs[len(ev_chargers)].get(
                                                "name",
                                                f"EV {len(ev_chargers) + 1}",
                                            ),
                                            "kw": 0.0,
                                            "soc": None,
                                            "plugged_in": False,
                                        }
                                    )

                                total_ev_kw = sum(ev.get("kw", 0.0) for ev in ev_chargers)
                                any_plugged = any(ev.get("plugged_in", False) for ev in ev_chargers)
                                emit_live_metrics(
                                    {
                                        "ev_chargers": self.latest_values["ev_chargers"],
                                        "ev_kw": total_ev_kw,
                                        "ev_plugged_in": any_plugged,
                                    }
                                )
                            continue

                        if data.get("type") == "event":
                            event = data.get("event", {})
                            entity_id = event.get("data", {}).get("entity_id")
                            new_state = event.get("data", {}).get("new_state", {})

                            if entity_id in self.monitored_entities:
                                self._handle_state_change(entity_id, new_state)

            except _HAAuthRejected as e:
                retry_cap = _RETRY_CAP_AUTH_SECONDS
                self._record_auth_rejection(e.reply)
            except Exception as e:
                logger.error(f"HA WebSocket error: {describe_exception(e)}")
            finally:
                if self.connected:
                    self.connected = False
                    self.stats["disconnected_at"] = datetime.now(UTC).isoformat()

            if self.running:
                await self._interruptible_sleep(min(retry_delay, retry_cap))
                retry_delay = min(retry_delay * 2, _RETRY_CAP_AUTH_SECONDS)

    def _sync_ev_schedules_on_startup(self, results: list[dict[str, Any]]) -> None:
        """Reconnect sync between HA and the state file for EV goals: HA wins.

        For each goal field (target SoC, ready-by datetime), adopt the HA
        value when it passes a sanity check (SoC in 1-100; datetime
        parseable and strictly in the future — a past/stale HA datetime is
        never adopted). Fields where HA is missing/insane keep the
        state-file value and get pushed back to HA once. Never blanket-
        overwrites either side, and never invents a goal that doesn't
        already exist on one side.
        """
        try:
            from datetime import datetime

            import pytz

            from backend.api.routers.ev import sync_goal_to_ha
            from backend.core.ev_goal import (
                apply_ha_ready_by,
                resolve_next_ready_by,
                stamp_ha_goal_update,
            )
            from backend.core.ev_state import update_ev_state
            from backend.core.ha_client import parse_ha_datetime_state

            # Map entity_id -> state dict from the get_states results
            ha_states = {s.get("entity_id"): s for s in results if s.get("entity_id")}

            cfg = load_yaml("config.yaml")
            timezone_name = cfg.get("timezone", "Europe/Stockholm")
            tz = pytz.timezone(timezone_name)
            now = datetime.now(tz)

            ev_chargers: list[dict[str, Any]] = cfg.get("ev_chargers") or []
            if not any(
                ev.get("ha_ready_by_entity") or ev.get("ha_target_soc_entity") for ev in ev_chargers
            ):
                # Nothing to sync — skip the locked state read-modify-write entirely.
                return

            to_push: list[tuple[str, int | None, datetime | None, str | None, str | None]] = []
            adopted: list[str] = []

            def _mutate(state_data: dict[str, dict[str, Any]]) -> None:
                for ev in ev_chargers:
                    if not ev.get("enabled", True):
                        continue
                    charger_id = str(ev.get("id"))

                    ha_ready_by_entity: str | None = ev.get("ha_ready_by_entity")
                    ha_target_soc_entity: str | None = ev.get("ha_target_soc_entity")
                    if not ha_ready_by_entity and not ha_target_soc_entity:
                        continue

                    charger_state = state_data.get(charger_id, {})

                    # Target SoC: sane HA value is 1-100.
                    ha_soc_val: int | None = None
                    if ha_target_soc_entity and ha_target_soc_entity in ha_states:
                        try:
                            val = ha_states[ha_target_soc_entity].get("state")
                            if val not in (None, "unknown", "unavailable", ""):
                                candidate = int(float(val))
                                if 1 <= candidate <= 100:
                                    ha_soc_val = candidate
                        except (TypeError, ValueError):
                            pass

                    # Ready-by: sane HA value parses and is strictly in the future.
                    ha_ready_by_dt: datetime | None = None
                    if ha_ready_by_entity and ha_ready_by_entity in ha_states:
                        raw_val = ha_states[ha_ready_by_entity].get("state")
                        parsed = parse_ha_datetime_state(raw_val, tz)
                        if parsed is not None and parsed > now:
                            ha_ready_by_dt = parsed

                    changed = False
                    if (
                        ha_soc_val is not None
                        and charger_state.get("target_soc_percent") != ha_soc_val
                    ):
                        charger_state["target_soc_percent"] = ha_soc_val
                        changed = True

                    if ha_ready_by_dt is not None and apply_ha_ready_by(
                        charger_state, ha_ready_by_dt.astimezone(tz)
                    ):
                        changed = True

                    if not charger_state:
                        # No goal on either side — nothing to adopt or push.
                        continue

                    if changed:
                        stamp_ha_goal_update(charger_state, now, tz)
                        state_data[charger_id] = charger_state
                        adopted.append(charger_id)
                        logger.info(
                            "Reconnect sync: adopted HA goal values for EV %s "
                            "(target=%s, ready_by=%s)",
                            charger_id,
                            charger_state.get("target_soc_percent"),
                            charger_state.get("ready_by"),
                        )

                    soc_needs_push = bool(ha_target_soc_entity) and ha_soc_val is None
                    ready_by_needs_push = bool(ha_ready_by_entity) and ha_ready_by_dt is None
                    if (soc_needs_push or ready_by_needs_push) and charger_state.get(
                        "target_soc_percent"
                    ) is not None:
                        ready_by_dt = resolve_next_ready_by(charger_state, now, tz)
                        to_push.append(
                            (
                                charger_id,
                                charger_state.get("target_soc_percent"),
                                ready_by_dt,
                                ha_target_soc_entity,
                                ha_ready_by_entity,
                            )
                        )

            update_ev_state(_mutate)

            if adopted:
                # Adopted HA goal values change the plan; a no-op reconcile never replans.
                from backend.services.scheduler_service import ReplanReason, request_replan

                request_replan(ReplanReason.GOAL_CHANGE, charger_ids=adopted)

            for charger_id, target_soc, ready_by_dt, target_soc_entity, ready_by_entity in to_push:
                task = asyncio.create_task(
                    sync_goal_to_ha(
                        charger_id,
                        target_soc,
                        ready_by_dt,
                        target_soc_entity,
                        ready_by_entity,
                    )
                )
                self.background_tasks.add(task)
                task.add_done_callback(self.background_tasks.discard)
                logger.info(
                    "Reconnect sync: pushing state goal for EV %s to HA (HA missing/insane)",
                    charger_id,
                )
        except Exception as e:
            logger.error("Error in EV schedule startup sync: %s", e, exc_info=True)

    def _request_vacation_replan(self, raw_state: Any) -> None:
        """Replan when the vacation entity flips on/off; the first value is stored silently."""
        state = str(raw_state).lower()
        if state in ("unavailable", "unknown", "none", ""):
            return
        vacation_on = state in ("on", "true", "yes", "1")
        previous = self._vacation_on
        self._vacation_on = vacation_on
        if previous is None or previous == vacation_on:
            return
        try:
            from backend.services.scheduler_service import ReplanReason, request_replan

            request_replan(ReplanReason.VACATION_CHANGE)
        except Exception as e:
            logger.error(f"Failed to request vacation replan: {e}")

    def _handle_state_change(self, entity_id: str, new_state: dict[str, Any] | None) -> None:
        if not new_state:
            return
        key = self.monitored_entities[entity_id]

        # Protection-point phase/voltage sensors (may also be mapped to another key).
        if entity_id in self._fuse_cfg.entities:
            self._handle_fuse_state(entity_id, new_state)
        if key in (_FUSE_PHASE_KEY, _FUSE_VOLTAGE_KEY):
            return

        # Handle vacation_mode (binary sensor/input_boolean)
        if key == "vacation_mode":
            try:
                state_val = new_state.get("state")
                # Emit entity change event
                from backend.events import emit_ha_entity_change

                # Filter attributes to avoid massive payloads (Rev U12)
                allowed_attrs = {
                    "friendly_name",
                    "unit_of_measurement",
                    "device_class",
                    "state_class",
                }
                filtered_attrs = {
                    k: v for k, v in new_state.get("attributes", {}).items() if k in allowed_attrs
                }

                logger.debug(f"DIAG: Emitting vacation_mode {entity_id}={state_val}")
                emit_ha_entity_change(
                    entity_id=entity_id,
                    state=str(state_val) if state_val is not None else "unknown",
                    attributes=filtered_attrs,
                )
            except Exception as e:
                logger.error(f"Failed to emit vacation_mode change: {e}")
            self._request_vacation_replan(new_state.get("state"))
            return

        # Rev F64: Handle EV plug sensor changes - indexed per EV
        if key and key.startswith("ev_plug_"):
            try:
                ev_idx = int(key.split("_")[-1])
                raw_state = new_state.get("state", "")
                state_val = str(raw_state).lower()
                logger.info(f"EV{ev_idx} plug state changed: {entity_id}={state_val}")

                ev_config = (
                    self.ev_charger_configs[ev_idx] if ev_idx < len(self.ev_charger_configs) else {}
                )
                charger_id = (
                    self.ev_charger_configs[ev_idx].get("id", f"ev_charger_{ev_idx}")
                    if ev_idx < len(self.ev_charger_configs)
                    else f"ev_charger_{ev_idx}"
                )
                # unavailable/unknown = charger unreachable, not unplugged: keep
                # the last known plug state (ev-missed-goal-recovery).
                is_plugged, unreachable = resolve_plug_state(
                    charger_id, raw_state, ev_config.get("plugged_in_states")
                )

                # Initialize ev_chargers data structure if needed
                ev_chargers: list[dict[str, Any]] = self.latest_values.get("ev_chargers", [])
                if not ev_chargers:
                    self.latest_values["ev_chargers"] = ev_chargers = []

                # Ensure we have entries for all configured EVs
                while len(ev_chargers) < len(self.ev_charger_configs):
                    ev_chargers.append(
                        {
                            "id": self.ev_charger_configs[len(ev_chargers)].get("id"),
                            "name": self.ev_charger_configs[len(ev_chargers)].get(
                                "name", f"EV {len(ev_chargers) + 1}"
                            ),
                            "kw": 0.0,
                            "soc": None,
                            "plugged_in": False,
                        }
                    )

                # Update this EV's plug status, remembering the derived value so
                # connected-to-connected state changes do not retrigger planning.
                previous_plugged = False
                was_unreachable = False
                if ev_idx < len(ev_chargers):
                    previous_plugged = bool(ev_chargers[ev_idx].get("plugged_in", False))
                    was_unreachable = bool(ev_chargers[ev_idx].get("unreachable", False))
                    if unreachable:
                        # Keep the plug state we already hold for this charger.
                        is_plugged = previous_plugged
                    ev_chargers[ev_idx]["plugged_in"] = is_plugged
                    ev_chargers[ev_idx]["unreachable"] = unreachable

                # Build aggregate for backward compat
                any_plugged = any(ev.get("plugged_in", False) for ev in ev_chargers)

                # Trigger immediate re-plan on plug-in or unplug (Task 7.2/7.3: pass charger ID)
                if unreachable:
                    logger.warning(
                        f"EV{ev_idx} ({charger_id}) charger unreachable ({state_val}) - "
                        f"keeping last known plug state plugged_in={is_plugged}, no re-plan"
                    )
                elif was_unreachable and is_plugged and is_plugged == previous_plugged:
                    if last_outage_minutes(charger_id) < plug_unreachable_grace_minutes(ev_config):
                        logger.info(
                            f"EV{ev_idx} ({charger_id}) reachable again within grace window - "
                            "no re-plan"
                        )
                    else:
                        logger.info(
                            f"EV{ev_idx} ({charger_id}) reachable again and connected - "
                            "triggering immediate re-plan"
                        )
                        self._trigger_ev_replan(charger_id=charger_id, plugged_in=True)
                elif is_plugged != previous_plugged:
                    if is_plugged:
                        logger.info(
                            f"EV{ev_idx} ({charger_id}) plugged in - triggering immediate re-plan"
                        )
                    else:
                        logger.info(
                            f"EV{ev_idx} ({charger_id}) unplugged - triggering immediate re-plan"
                        )
                    self._trigger_ev_replan(charger_id=charger_id, plugged_in=is_plugged)
                elif is_plugged:
                    logger.info(
                        f"EV{ev_idx} ({charger_id}) remains connected; skipping duplicate re-plan"
                    )
                else:
                    logger.info(
                        f"EV{ev_idx} ({charger_id}) remains disconnected; skipping duplicate re-plan"
                    )

                # Emit entity change event
                from backend.events import emit_ha_entity_change

                emit_ha_entity_change(entity_id=entity_id, state=state_val)

                # Also emit via live_metrics for instant UI response in PowerFlowCard
                from backend.events import emit_live_metrics

                # Emit full ev_chargers array plus aggregate for backward compat
                emit_live_metrics(
                    {
                        "ev_chargers": ev_chargers,
                        "ev_plugged_in": any_plugged,
                    }
                )
            except Exception as e:
                logger.error(f"Failed to handle EV plug change: {e}")
            return

        # Handle EV ready-by and target-SoC changes from HA (HA wins)
        if key and (key.startswith("ev_ready_by_") or key.startswith("ev_target_soc_")):
            try:
                ev_idx = int(key.split("_")[-1])
                charger_id = (
                    self.ev_charger_configs[ev_idx].get("id")
                    if ev_idx < len(self.ev_charger_configs)
                    else None
                )
                if not charger_id:
                    return

                # Debounce check: skip if within 5s of a Darkstar write
                import time

                import pytz

                from backend.core.ev_goal import apply_ha_ready_by, stamp_ha_goal_update
                from backend.core.ev_state import last_darkstar_write, update_ev_state
                from backend.core.ha_client import parse_ha_datetime_state

                last_write = last_darkstar_write.get(charger_id, 0.0)
                if time.time() - last_write < 5.0:
                    logger.debug(
                        "Debounce: skipping HA change event for EV %s within 5s of Darkstar write",
                        charger_id,
                    )
                    return

                state_val = new_state.get("state")
                if state_val in (None, "unknown", "unavailable", "", "None"):
                    return

                tz_name = load_yaml("config.yaml").get("timezone", "Europe/Stockholm")
                tz = pytz.timezone(tz_name)

                outcome: dict[str, Any] = {"changed": False, "charger_state": {}}

                def _mutate(state_data: dict[str, dict[str, Any]]) -> None:
                    charger_state = state_data.get(charger_id, {})
                    changed = False
                    if key.startswith("ev_ready_by_"):
                        dt = parse_ha_datetime_state(state_val, tz)
                        if dt is None:
                            logger.warning(
                                "Could not parse HA ready-by value %r for EV %s",
                                state_val,
                                charger_id,
                            )
                        else:
                            # HA ready-by is always a one-off goal (ha-schedule-sync).
                            changed = apply_ha_ready_by(charger_state, dt.astimezone(tz))
                    elif key.startswith("ev_target_soc_"):
                        try:
                            target_soc = int(float(state_val))
                            if (
                                0 <= target_soc <= 100
                                and charger_state.get("target_soc_percent") != target_soc
                            ):
                                charger_state["target_soc_percent"] = target_soc
                                changed = True
                        except (TypeError, ValueError) as e:
                            logger.error("Error parsing target SoC from HA: %s", e)

                    if changed:
                        # A target-SoC-only change never touches repeat.
                        stamp_ha_goal_update(charger_state, datetime.now(UTC), tz)
                        state_data[charger_id] = charger_state

                    outcome["changed"] = changed
                    outcome["charger_state"] = charger_state

                update_ev_state(_mutate)

                if outcome["changed"]:
                    logger.info(
                        "HA state changed - Updated state goal for EV %s: %s",
                        charger_id,
                        outcome["charger_state"],
                    )

                    # Emit ev_schedule_changed Socket.IO event
                    from backend.core.websockets import ws_manager

                    ws_manager.emit_sync(
                        "ev_schedule_changed", {"charger_id": charger_id, "id": charger_id}
                    )

                    from backend.services.scheduler_service import ReplanReason, request_replan

                    request_replan(ReplanReason.GOAL_CHANGE, charger_ids=[charger_id])
            except Exception as e:
                logger.error(f"Failed to handle HA EV schedule change: {e}", exc_info=True)
            return

        # Rev F64: Handle EV SoC changes - indexed per EV
        if key and key.startswith("ev_soc_"):
            try:
                ev_idx = int(key.split("_")[-1])
                state_val = new_state.get("state")
                logger.debug(f"EV{ev_idx} SoC updated: {entity_id}={state_val}")

                # Parse SoC value for live metrics
                soc_val = (
                    float(state_val) if state_val not in (None, "unknown", "unavailable") else None
                )

                # Initialize ev_chargers data structure if needed
                ev_chargers: list[dict[str, Any]] = self.latest_values.get("ev_chargers", [])
                if not ev_chargers:
                    self.latest_values["ev_chargers"] = ev_chargers = []

                # Ensure we have entries for all configured EVs
                while len(ev_chargers) < len(self.ev_charger_configs):
                    ev_chargers.append(
                        {
                            "id": self.ev_charger_configs[len(ev_chargers)].get("id"),
                            "name": self.ev_charger_configs[len(ev_chargers)].get(
                                "name", f"EV {len(ev_chargers) + 1}"
                            ),
                            "kw": 0.0,
                            "soc": None,
                            "plugged_in": False,
                        }
                    )

                # Update this EV's SoC
                if ev_idx < len(ev_chargers):
                    ev_chargers[ev_idx]["soc"] = soc_val

                # Build aggregate ev_kw for backward compat
                total_ev_kw = sum(ev.get("kw", 0.0) for ev in ev_chargers)

                # Emit via live_metrics for UI display
                from backend.events import emit_live_metrics

                emit_live_metrics(
                    {
                        "ev_chargers": ev_chargers,
                        "ev_kw": total_ev_kw,
                    }
                )
            except Exception as e:
                logger.error(f"Failed to handle EV SoC change: {e}")
            return

        # Rev F64: Handle EV power changes - indexed per EV (MUST be before numeric early return)
        if key and key.startswith("ev_kw_"):
            try:
                ev_idx = int(key.split("_")[-1])
                state_val = new_state.get("state")
                logger.debug(f"EV{ev_idx} power updated: {entity_id}={state_val}")

                # Parse numeric value (handle unknown/unavailable gracefully)
                value = 0.0
                if state_val and str(state_val).lower() not in (
                    "unknown",
                    "unavailable",
                    "none",
                    "null",
                    "",
                ):
                    value = self._power_to_kw(float(state_val), new_state, entity_id, EV_POWER)

                    # Apply inversion if configured
                    if self.inversion_flags.get(key, False):
                        value = -value

                    # Sanitize value (prevent NaN/Inf from crashing JSON transport)
                    import math

                    if math.isnan(value) or math.isinf(value):
                        logger.warning(f"DIAG: Sanitized invalid float for {key}: {value} -> 0.0")
                        value = 0.0

                # Initialize ev_chargers data structure if needed
                ev_chargers: list[dict[str, Any]] = self.latest_values.get("ev_chargers", [])
                if not ev_chargers:
                    self.latest_values["ev_chargers"] = ev_chargers = []

                # Ensure we have entries for all configured EVs
                while len(ev_chargers) < len(self.ev_charger_configs):
                    ev_chargers.append(
                        {
                            "id": self.ev_charger_configs[len(ev_chargers)].get("id"),
                            "name": self.ev_charger_configs[len(ev_chargers)].get(
                                "name", f"EV {len(ev_chargers) + 1}"
                            ),
                            "kw": 0.0,
                            "soc": None,
                            "plugged_in": False,
                        }
                    )

                # Update this EV's power
                if ev_idx < len(ev_chargers):
                    ev_chargers[ev_idx]["kw"] = value

                # Build aggregate for backward compat
                total_ev_kw = sum(ev.get("kw", 0.0) for ev in ev_chargers)
                any_plugged = any(ev.get("plugged_in", False) for ev in ev_chargers)

                # Emit via live_metrics
                from backend.events import emit_live_metrics

                emit_live_metrics(
                    {
                        "ev_chargers": ev_chargers,
                        "ev_kw": total_ev_kw,
                        "ev_plugged_in": any_plugged,
                    }
                )
            except Exception as e:
                logger.error(f"Failed to handle EV power change: {e}")
            return

        # ARC15: Handle water heater power changes - indexed per heater
        if key and key.startswith("water_kw_"):
            try:
                wh_idx = int(key.split("_")[-1])
                state_val = new_state.get("state")
                logger.debug(f"WH{wh_idx} power updated: {entity_id}={state_val}")

                # Parse numeric value (handle unknown/unavailable gracefully)
                value = 0.0
                if state_val and str(state_val).lower() not in (
                    "unknown",
                    "unavailable",
                    "none",
                    "null",
                    "",
                ):
                    value = self._power_to_kw(float(state_val), new_state, entity_id, WATER_POWER)

                    # Apply inversion if configured
                    if self.inversion_flags.get(key, False):
                        value = -value

                    # Sanitize value (prevent NaN/Inf from crashing JSON transport)
                    import math

                    if math.isnan(value) or math.isinf(value):
                        logger.warning(f"DIAG: Sanitized invalid float for {key}: {value} -> 0.0")
                        value = 0.0

                # Initialize water_heater data structure if needed
                water_heaters: list[dict[str, Any]] = self.latest_values.get("water_heaters", [])
                if not water_heaters:
                    self.latest_values["water_heaters"] = water_heaters = []

                # Ensure we have entries for all configured water heaters
                while len(water_heaters) < len(self.water_heater_configs):
                    water_heaters.append(
                        {
                            "name": self.water_heater_configs[len(water_heaters)].get(
                                "name", f"Water Heater {len(water_heaters) + 1}"
                            ),
                            "kw": 0.0,
                        }
                    )

                # Update this water heater's power
                if wh_idx < len(water_heaters):
                    water_heaters[wh_idx]["kw"] = value

                # Build aggregate for backward compat
                total_wh_kw = sum(wh.get("kw", 0.0) for wh in water_heaters)

                # Emit via live_metrics
                from backend.events import emit_live_metrics

                emit_live_metrics(
                    {
                        "water_heaters": water_heaters,
                        "water_kw": total_wh_kw,
                    }
                )
            except Exception as e:
                logger.error(f"Failed to handle water heater power change: {e}")
            return

        # Handle numeric sensors (existing logic)
        state_val: Any = None
        try:
            state_val = new_state.get("state")
            if state_val is None or str(state_val).lower() in (
                "unknown",
                "unavailable",
                "none",
                "null",
                "",
            ):
                return

            value = float(state_val)
            power_path_key = _POWER_PATH_KEYS.get(key or "")
            if power_path_key is not None:
                value = self._power_to_kw(value, new_state, entity_id, power_path_key)

            # Apply inversion if configured
            if self.inversion_flags.get(key, False):
                value = -value

            # Sanitize value (prevent NaN/Inf from crashing JSON transport)
            import math

            if math.isnan(value) or math.isinf(value):
                logger.warning(f"DIAG: Sanitized invalid float for {key}: {value} -> 0.0")
                value = 0.0

            # Emit
            payload = {key: value}

            # Synthetic Net Calculation for Dual Meter (REV // UI5)
            if key in ("grid_import_kw", "grid_export_kw"):
                self.latest_values[key] = value
                # Default to 0.0 if one side hasn't been seen yet
                i = self.latest_values.get("grid_import_kw", 0.0)
                e = self.latest_values.get("grid_export_kw", 0.0)
                payload["grid_kw"] = i - e

            # Import here to avoid circular imports at module level
            from backend.events import emit_live_metrics

            # DIAG: Log every emission for now to prove data flow
            logger.debug(f"DIAG: Emitting live_metrics for {key} raw={state_val} val={value}")

            # Include EV plug state if we know it (Rev UI18)
            if "ev_plugged_in" in self.latest_values:
                payload["ev_plugged_in"] = self.latest_values["ev_plugged_in"]

            emit_live_metrics(payload)

            # Update Runtime Stats
            self.stats["metrics_emitted"] += 1
            self.stats["last_emit_at"] = datetime.now(UTC).isoformat()

        except (ValueError, TypeError) as e:
            # Catch parsing errors
            logger.warning(f"DIAG: Failed to parse state for {entity_id} value='{state_val}': {e}")

            # Record error in stats
            err_entry = {
                "time": datetime.now(UTC).isoformat(),
                "type": "parsing_error",
                "entity": entity_id,
                "value": str(state_val),
                "error": str(e),
            }
            self.stats["errors"].append(err_entry)
            # Keep only last 5
            if len(self.stats["errors"]) > 5:
                self.stats["errors"].pop(0)

        finally:
            self.stats["events_processed"] += 1

    def stop(self):
        """Signal the WebSocket client to stop."""
        self.running = False
        logger.info("HA WebSocket client stop requested")

    @property
    def thread_alive(self) -> bool:
        """True while the listener thread exists and has not exited."""
        return self._thread is not None and self._thread.is_alive()

    def ensure_running(self) -> bool:
        """Restart the listener thread if it died while the client was not stopped.

        Returns True when a new thread was started. A live listener is never
        duplicated and a client that was stopped on purpose stays stopped.
        """
        if not self.running or self.thread_alive:
            return False
        logger.warning("HA WebSocket listener thread is not alive - restarting")
        self.start()
        return True

    def start(self):
        if self.thread_alive:
            self.running = True
            return
        self.running = True

        def _run_ws():
            """Thread target with exception handling to prevent silent crashes."""
            try:
                asyncio.run(self.connect())
            except Exception as e:
                logger.error(f"HA WebSocket thread crashed: {e}", exc_info=True)

        logger.info(f"🔗 Connecting to HA WebSocket: {self.url}")
        self._thread = threading.Thread(target=_run_ws, daemon=True, name="HA-WebSocket")
        self._thread.start()

    def _configure_fuse_phases(self, cfg: dict[str, Any], mapping: dict[str, str]) -> None:
        """Monitor every enabled protection point's phase sensors (and the grid
        voltage sensors their W to A conversion needs); entities already mapped
        to a live_metrics key keep it and are additionally tracked for phases."""
        try:
            lb = parse_load_balancing(cfg)
        except Exception as e:
            logger.warning("Protection-point phase push disabled: %s", e)
            lb = None
        points = tuple(p for p in lb.protection_points if any(p.phase_sensors)) if lb else ()
        if lb is None or not lb.enabled or not points:
            self._fuse_cfg = _FuseConfig()
        else:
            sensors: dict[str, Any] = cfg.get("input_sensors", {})
            voltage_entities = {
                phase: str(sensors[key])
                for phase, key in (
                    (1, "grid_voltage_l1"),
                    (2, "grid_voltage_l2"),
                    (3, "grid_voltage_l3"),
                )
                if sensors.get(key)
            }
            self._fuse_cfg = _FuseConfig(points, voltage_entities, lb.nominal_voltage_v)
            for entity in self._fuse_cfg.phase_entities:
                mapping.setdefault(entity, _FUSE_PHASE_KEY)
            for entity in voltage_entities.values():
                mapping.setdefault(entity, _FUSE_VOLTAGE_KEY)
        tracked = self._fuse_cfg.entities
        self._fuse_states = {e: s for e, s in self._fuse_states.items() if e in tracked}
        live_ids = {p.id for p in self._fuse_cfg.points}
        self._fuse_amps = {pid: a for pid, a in self._fuse_amps.items() if pid in live_ids}

    def _handle_fuse_state(self, entity_id: str, new_state: dict[str, Any]) -> None:
        """Convert a changed phase/voltage sensor to amps for every point using it
        and push all points' live phase currents (same conversion as the balancer)."""
        try:
            self._fuse_states[entity_id] = new_state
            cfg = self._fuse_cfg
            voltage_changed = entity_id in cfg.voltage_entities.values()
            results = self._fuse_results()
            for point in cfg.points:
                if not voltage_changed and entity_id not in point.phase_sensors:
                    continue
                reading, _ = parse_point_reading(
                    point,
                    results,
                    cfg.voltage_entities,
                    cfg.nominal_voltage_v,
                    _fuse_safe_float,
                    warn_unrecognized=False,
                )
                self._fuse_amps[point.id] = self._amps_payload(reading.current_a)
            self._emit_fuse_phases()
        except Exception as e:
            logger.error(f"Failed to handle protection point phase change: {e}")

    def _emit_fuse_phases(self) -> None:
        """Push every point's live phase currents (the whole map: live_metrics
        merges shallowly, so a partial map would drop the other points)."""
        from backend.events import emit_live_metrics

        now = datetime.now(UTC).isoformat()
        emit_live_metrics(
            {
                "fuse_phases": {
                    "points": {pid: dict(amps) for pid, amps in self._fuse_amps.items()},
                    "sampled_at": now,
                }
            }
        )

    def reload_monitored_entities(self) -> set[str]:
        """Reload the monitored entities mapping from config.yaml and HA params from secrets.yaml.

        Returns the entity ids that became monitored as a result of this
        reload. The websocket subscription carries only *changes*, so an
        entity added to the config after startup stays invisible until it
        happens to change on its own — callers seed its current state from
        the returned set (see ``reload_ha_socket_client_async``).
        """
        logger.info("Reloading HA configuration...")
        previous = set(self.monitored_entities)
        self._load_config()
        had_points = bool(self._fuse_cfg.points)
        self.monitored_entities = self._get_monitored_entities()
        self._refresh_fuse_phases(had_points)
        self.ensure_running()
        added = set(self.monitored_entities) - previous
        if added:
            logger.info("Now monitoring %d newly configured HA entities", len(added))
        return added

    def _refresh_fuse_phases(self, had_points: bool) -> None:
        """After a config reload, re-push the points from cached sensor states
        (a new point sharing an already-seen entity gets no change event)."""
        cfg = self._fuse_cfg
        if not cfg.points:
            if had_points:
                from backend.events import emit_live_metrics

                emit_live_metrics({"fuse_phases": None})
            return
        results = self._fuse_results()
        for point in cfg.points:
            reading, _ = parse_point_reading(
                point,
                results,
                cfg.voltage_entities,
                cfg.nominal_voltage_v,
                _fuse_safe_float,
                warn_unrecognized=False,
            )
            if reading.current_a:
                self._fuse_amps[point.id] = self._amps_payload(reading.current_a)
        if self._fuse_amps:
            self._emit_fuse_phases()

    def _fuse_results(self) -> dict[str, Any]:
        """Cached sensor states keyed as the shared phase parser expects."""
        cfg = self._fuse_cfg
        results: dict[str, Any] = {
            f"phase_entity:{e}": self._fuse_states.get(e) for e in cfg.phase_entities
        }
        for phase, entity in cfg.voltage_entities.items():
            results[f"grid_voltage_l{phase}"] = self._fuse_states.get(entity)
        return results

    @staticmethod
    def _amps_payload(current_a: dict[int, float]) -> dict[str, float]:
        return {str(phase): round(amps, 3) for phase, amps in current_a.items()}

    async def reload_and_seed_entities(self) -> set[str]:
        """Reload monitored entities and seed the current state of the new ones.

        Adding an entity to the config only extends the local filter applied
        to the (already running) ``state_changed`` subscription — it does not
        replay that entity's present value. Without this seeding step a
        ready-by or target SoC already set in Home Assistant before the config
        save stayed unseen until the entity next changed or Darkstar
        restarted, with no error anywhere: the planner just reported "no
        active deadline" forever.

        Newly monitored entities are fetched over REST and pushed through the
        normal change handler. The EV goal sync is then re-run over *all* EV
        goal entities, not only the new ones, because that sync reads an
        absent entity as "HA has no value" and would push a stale local goal
        back over a good HA value.
        """
        from backend.core.ha_client import get_ha_entity_state

        added = self.reload_monitored_entities()
        if not added:
            return added

        ev_goal_entities = {
            entity_id
            for entity_id, key in self.monitored_entities.items()
            if key.startswith(("ev_ready_by_", "ev_target_soc_"))
        }

        fetched: list[dict[str, Any]] = []
        for entity_id in sorted(added | ev_goal_entities):
            state = await get_ha_entity_state(entity_id)
            if not state:
                continue
            fetched.append(state)
            if entity_id in added:
                try:
                    self._handle_state_change(entity_id, state)
                except Exception as e:
                    logger.warning("Failed to seed state for new entity %s: %s", entity_id, e)

        if fetched and added & ev_goal_entities:
            self._sync_ev_schedules_on_startup(fetched)

        return added

    def _trigger_ev_replan(self, charger_id: str | None = None, plugged_in: bool = True):
        """Trigger immediate re-planning for EV state changes (Rev K25 + EVFIX + Task 7.2/7.3).

        Args:
            charger_id: ID of the charger that triggered the replan. When provided,
                checks that specific charger's replan_on_plugin/replan_on_unplug setting.
                Falls back to checking the first enabled charger if not provided.
            plugged_in: True if the EV just plugged in, False if it unplugged.
        """
        try:
            # Check if replan_on_plugin/replan_on_unplug is enabled in config (Rev EVFIX: use ev_chargers[])
            cfg = load_yaml("config.yaml")
            ev_chargers = cfg.get("ev_chargers", [])

            # Task 7.2: Find the specific charger that triggered the replan (or first enabled)
            triggering_ev = None
            if charger_id:
                for ev in ev_chargers:
                    if ev.get("enabled", True) and ev.get("id") == charger_id:
                        triggering_ev = ev
                        break
            if triggering_ev is None:
                # Fallback: first enabled charger
                for ev in ev_chargers:
                    if ev.get("enabled", True):
                        triggering_ev = ev
                        break

            if not triggering_ev:
                logger.debug("No enabled EV charger found, skipping replan")
                return

            if plugged_in:
                if not triggering_ev.get("replan_on_plugin", True):
                    logger.debug(
                        "EV replan on plugin disabled for charger: %s",
                        triggering_ev.get("name", "unknown"),
                    )
                    return
            else:
                if not triggering_ev.get("replan_on_unplug", False):
                    logger.debug(
                        "EV replan on unplug disabled for charger: %s",
                        triggering_ev.get("name", "unknown"),
                    )
                    return

            from backend.services.scheduler_service import ReplanReason, request_replan

            # Task 7.3: override that specific charger's plug state in the run
            effective_charger_id = charger_id or triggering_ev.get("id")
            logger.info(
                "Triggering immediate EV re-plan for charger %s (plugged_in=%s)",
                effective_charger_id,
                plugged_in,
            )
            request_replan(
                ReplanReason.PLUG_IN if plugged_in else ReplanReason.UNPLUG,
                ev_overrides={str(effective_charger_id): plugged_in},
            )

        except Exception as e:
            logger.error(f"Failed to trigger EV re-plan: {e}")


# Global instance
_ha_client = None


def start_ha_socket_client():
    """Start the HA WebSocket client for live sensor updates."""
    global _ha_client
    logger.info("🔌 Starting HA WebSocket client...")
    if _ha_client is None:
        try:
            _ha_client = HAWebSocketClient()
            _ha_client.start()
            logger.info("✅ HA WebSocket client initialized")
        except Exception as e:
            logger.error(f"Failed to start HA WebSocket client: {e}", exc_info=True)
    else:
        _ha_client.ensure_running()


def reload_ha_socket_client() -> set[str]:
    """Trigger a reload of the monitored entities in the running client.

    Returns the newly monitored entity ids. Prefer
    ``reload_ha_socket_client_async`` from async callers: it also seeds the
    current state of those entities, which this synchronous variant cannot do.
    """
    if _ha_client:
        return _ha_client.reload_monitored_entities()
    return set()


async def reload_ha_socket_client_async() -> set[str]:
    """Reload monitored entities and seed the current state of the new ones.

    Prefer this over ``reload_ha_socket_client`` wherever an event loop is
    available — see ``HAWebSocketClient.reload_and_seed_entities``.
    """
    if _ha_client is None:
        return set()
    return await _ha_client.reload_and_seed_entities()


def stop_ha_socket_client():
    """Stop the HA WebSocket client."""
    global _ha_client
    if _ha_client is not None:
        _ha_client.stop()
        logger.info("✅ HA WebSocket client stop requested")


def get_ha_socket_status() -> dict[str, Any]:
    """Return diagnostic info about HA WebSocket connection."""
    if _ha_client is None:
        return {"status": "not_started", "monitored_entities": {}}

    if not _ha_client.running:
        status = "stopped"
    elif _ha_client.thread_alive:
        status = "running"
    else:
        status = "dead"

    # Return full stats for debugging without logs
    return {
        "status": status,
        "connected": _ha_client.connected,
        "thread_alive": _ha_client.thread_alive,
        "last_auth_error": _ha_client.last_auth_error,
        "url": _ha_client.url,
        "monitored_entities": _ha_client.monitored_entities,
        "stats": _ha_client.stats,
        "config": {
            "has_token": bool(_ha_client.token),
            "token_len": len(_ha_client.token) if _ha_client.token else 0,
        },
    }

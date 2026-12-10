import logging
from datetime import UTC, datetime
from typing import Any, cast

from backend.core.websockets import ws_manager

logger = logging.getLogger("darkstar.events")

# Caches for latest state (Rev U7/U22)
# We can use a simple dict if we assume the manager handles threading safety for us,
# but keeping a local cache for 'connect' handling is good.
_LATEST_METRICS: dict[str, Any] = {}
_LATEST_STATUS: dict[str, Any] = {}


def emit_status_update(status_data: dict[str, Any]):
    """Broadcast executor status update (Thread-safe)."""
    # status_data is typed as dict[str, Any]
    _LATEST_STATUS.update(status_data)
    # emit_sync handles the bridge to the async loop
    ws_manager.emit_sync("executor_status", status_data)


def emit_live_metrics(live_data: dict[str, Any]):
    """Broadcast live metrics (Thread-safe)."""
    # live_data is typed as dict[str, Any]
    _LATEST_METRICS.update(live_data)
    ws_manager.emit_sync("live_metrics", live_data)


def emit_plan_updated():
    """Notify clients of plan update."""
    ws_manager.emit_sync("plan_updated", {"timestamp": "now"})


def emit_ha_entity_change(entity_id: str, state: str, attributes: dict[str, Any] | None = None):
    """Broadcast HA entity change."""
    filtered = {
        k: v
        for k, v in (attributes or {}).items()
        if k in ["unit_of_measurement", "icon", "friendly_name", "device_class"]
    }
    payload: dict[str, Any] = {"entity_id": entity_id, "state": state, "attributes": filtered}
    ws_manager.emit_sync("ha_entity_change", payload)


# Register Event Handlers
# This code runs on import, so when 'backend.events' is imported by main or others,
# the handlers are registered on the singleton SIO instance.


@ws_manager.sio.on("connect")  # pyright: ignore [reportUnknownMemberType, reportUntypedFunctionDecorator]
async def handle_connect(sid: str, environ: dict[str, Any]):
    logger.info(f"🔌 Client connected: {sid}")
    # Send cached state
    await send_snapshot(sid)


# Events a client may ask a replay of (what a fresh connect receives).
SNAPSHOT_EVENTS = ("live_metrics", "executor_status")


def snapshot_payloads(events: Any = None) -> dict[str, dict[str, Any]]:
    """Current cached payload per replayable event (empty caches are omitted).

    `load_balancing` is re-stamped with the send time so the client can age it
    against the server clock instead of its own.
    """
    wanted = (
        [e for e in cast("list[Any]", events) if e in SNAPSHOT_EVENTS]
        if isinstance(events, (list, tuple))
        else list(SNAPSHOT_EVENTS)
    )
    payloads: dict[str, dict[str, Any]] = {}
    if "live_metrics" in wanted and _LATEST_METRICS:
        metrics = dict(_LATEST_METRICS)
        balancing = metrics.get("load_balancing")
        if isinstance(balancing, dict):
            metrics["load_balancing"] = {
                **balancing,
                "server_now": datetime.now(UTC).isoformat(),
            }
        payloads["live_metrics"] = metrics
    if "executor_status" in wanted and _LATEST_STATUS:
        payloads["executor_status"] = dict(_LATEST_STATUS)
    return payloads


async def send_snapshot(sid: str, events: Any = None) -> list[str]:
    """Replay the cached live state to one client; returns the events sent."""
    payloads = snapshot_payloads(events)
    for event, payload in payloads.items():
        await ws_manager.emit(event, payload, to=sid)
    return list(payloads)


@ws_manager.sio.on("request_snapshot")  # pyright: ignore [reportUnknownMemberType, reportUntypedFunctionDecorator]
async def handle_request_snapshot(sid: str, data: Any = None) -> dict[str, Any]:
    """A client that (re)starts listening asks for the current state: deltas are
    pushed on change only, so a late listener would otherwise miss quiet values."""
    events = cast("dict[str, Any]", data).get("events") if isinstance(data, dict) else None
    sent = await send_snapshot(sid, events)
    return {"ok": True, "sent": sent}


@ws_manager.sio.on("disconnect")  # pyright: ignore [reportUnknownMemberType, reportUntypedFunctionDecorator]
async def handle_disconnect(sid: str):
    logger.info(f"Client disconnected: {sid}")

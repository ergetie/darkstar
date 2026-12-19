import asyncio
import logging
import traceback
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, cast

import pytz
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from backend.config_migration import update_config
from backend.core.secrets import load_yaml
from backend.core.vacation import (
    config_timezone,
    format_local_datetime,
    parse_local_datetime,
    resolve_vacation,
)

logger = logging.getLogger("darkstar.api.water")

router = APIRouter(prefix="/api/water", tags=["water"])


@router.get(
    "/boost",
    summary="Get Water Boost Status",
    description="Get current water boost status from executor.",
)
async def get_water_boost() -> dict[str, Any]:
    """Get current water boost status from executor."""
    from backend.api.routers.executor import get_executor_instance

    executor = get_executor_instance()
    if not executor:
        return {
            "boost": False,
            "active": False,
            "heaters": {},
            "expires_at": None,
            "source": "no_executor",
        }

    if hasattr(executor, "get_water_boost_status"):
        status = executor.get_water_boost_status() or {}
        return {
            "boost": bool(status.get("active")),
            "active": bool(status.get("active")),
            "heaters": status.get("heaters", {}),
            "expires_at": status.get("expires_at"),
            "source": "executor",
        }
    return {"boost": False, "active": False, "heaters": {}, "source": "executor"}


class WaterBoostRequest(BaseModel):
    duration_minutes: int = 60
    heater_ids: list[str] | None = None


@router.post(
    "/boost",
    summary="Set Water Boost",
    description="Activate water heater boost via executor quick action.",
)
async def set_water_boost(req: WaterBoostRequest) -> dict[str, Any]:
    """Activate water heater boost via executor quick action."""
    try:
        from backend.api.routers.executor import (
            get_executor_instance,
        )

        executor = get_executor_instance()
        if not executor:
            logger.error("Executor unavailable for water boost")
            raise HTTPException(503, "Executor not available")
        if hasattr(executor, "set_water_boost"):
            result = executor.set_water_boost(  # pyright: ignore [reportUnknownMemberType]
                duration_minutes=req.duration_minutes,
                heater_ids=req.heater_ids,
            )
            if not result.get("success"):
                logger.error(f"Failed to set water boost: {result.get('error')}")
                status_code = 400 if result.get("unknown_heater_ids") else 500
                raise HTTPException(
                    status_code, f"Failed to set water boost: {result.get('error')}"
                )

            logger.info(f"Water boost activated successfully for {req.duration_minutes} minutes")
            return {
                "status": "success",
                "message": f"Water boost activated for {req.duration_minutes} minutes",
            }

        logger.error("Executor missing set_water_boost method")
        raise HTTPException(501, "Water boost not supported by executor")
    except HTTPException:
        raise
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    except Exception as e:
        logger.error(f"Error setting water boost: {e}\n{traceback.format_exc()}")
        raise HTTPException(500, f"Internal error setting water boost: {e}") from e


@router.delete(
    "/boost",
    summary="Cancel Water Boost",
    description="Cancel active water boost.",
)
async def cancel_water_boost(req: WaterBoostRequest | None = None) -> dict[str, Any]:
    """Cancel active water boost."""
    try:
        from backend.api.routers.executor import (
            get_executor_instance,
        )

        executor = get_executor_instance()
        if executor and hasattr(executor, "clear_water_boost"):
            result = executor.clear_water_boost(heater_ids=req.heater_ids if req else None)
            if not result.get("success"):
                status_code = 400 if result.get("unknown_heater_ids") else 500
                raise HTTPException(
                    status_code, f"Failed to cancel water boost: {result.get('error')}"
                )
            logger.info("Water boost cancelled successfully")
        return {"status": "success", "message": "Water boost cancelled"}
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error cancelling water boost: {e}\n{traceback.format_exc()}")
        raise HTTPException(500, f"Internal error cancelling water boost: {e}") from e


# ---------------------------------------------------------------------------
# Vacation mode
# ---------------------------------------------------------------------------

VACATION_MAX_DAYS = 365
VACATION_SWITCHABLE_DOMAINS = ("input_boolean", "switch")


class VacationRequest(BaseModel):
    start: str | None = None
    end: str | None = None


def _vacation_entity(config: dict[str, Any]) -> str | None:
    sensors: Any = config.get("input_sensors")
    entity: Any = (
        cast("dict[str, Any]", sensors).get("vacation_mode") if isinstance(sensors, dict) else None
    )
    return str(entity) if entity else None


async def _read_vacation_ha_state(entity_id: str | None) -> str | None:
    if not entity_id:
        return None
    from backend.core.ha_client import get_ha_entity_state

    try:
        state = await get_ha_entity_state(entity_id)
    except Exception as exc:
        logger.warning("Could not read vacation entity %s: %s", entity_id, exc)
        return None
    raw = state.get("state") if isinstance(state, dict) else None
    return str(raw).lower() if raw is not None else None


async def build_vacation_status(
    config: dict[str, Any] | None = None, ha_state_override: str | None = None
) -> dict[str, Any]:
    """Resolver result as the API/UI shape (local datetimes in the config timezone).

    ``ha_state_override`` replaces the live entity read (used right after switching
    the entity off, before Home Assistant reports the new state back).
    """
    cfg = config if config is not None else load_yaml("config.yaml")
    tz = config_timezone(cfg)
    entity_id = _vacation_entity(cfg)
    ha_state = ha_state_override or await _read_vacation_ha_state(entity_id)
    ha_on = ha_state in ("on", "true", "yes", "1")
    status = resolve_vacation(cfg, ha_on, datetime.now(pytz.UTC))
    domain = entity_id.split(".", 1)[0] if entity_id else None
    return {
        "active": status.active,
        "scheduled": status.scheduled,
        "source": status.source,
        "start": format_local_datetime(status.start, tz) if status.start else None,
        "end": format_local_datetime(status.end, tz) if status.end else None,
        "timezone": str(tz),
        "ha_entity_id": entity_id,
        "ha_state": ha_state,
        "ha_controllable": domain in VACATION_SWITCHABLE_DOMAINS,
    }


async def _vacation_changed() -> None:
    from backend.core.websockets import ws_manager
    from backend.services.scheduler_service import ReplanReason, request_replan

    await ws_manager.emit("vacation_updated", {"timestamp": datetime.now(pytz.UTC).isoformat()})
    request_replan(ReplanReason.VACATION_CHANGE)


async def _write_vacation(start: str, end: str, enabled: bool) -> None:
    def mutate(data: dict[str, Any]) -> None:
        water: Any = data.setdefault("water_heating", {})
        vacation: Any = water.setdefault("vacation_mode", {})
        vacation["enabled"] = enabled
        vacation["start"] = start
        vacation["end"] = end

    if not await asyncio.to_thread(update_config, Path("config.yaml"), mutate):
        raise HTTPException(
            500,
            "Config save failed; ensure config targets persistent storage and check server logs",
        )


@router.get(
    "/vacation",
    summary="Get Vacation Status",
    description="Effective vacation state (window or Home Assistant entity) from the single resolver.",
)
async def get_vacation() -> dict[str, Any]:
    return await build_vacation_status()


@router.post(
    "/vacation",
    summary="Schedule Vacation",
    description="Schedule a vacation window (local YYYY-MM-DDTHH:MM). End is required.",
)
async def set_vacation(req: VacationRequest) -> dict[str, Any]:
    config = load_yaml("config.yaml")
    tz = config_timezone(config)
    now = datetime.now(pytz.UTC)
    try:
        start = parse_local_datetime(req.start, tz)
        end = parse_local_datetime(req.end, tz)
    except ValueError as exc:
        raise HTTPException(400, f"Invalid vacation time: {exc}") from exc
    if end is None:
        raise HTTPException(400, "Vacation end is required")
    if end <= now:
        raise HTTPException(400, "Vacation end must be in the future")
    if start is not None and end <= start:
        raise HTTPException(400, "Vacation end must be after its start")
    if end - (start or now) > timedelta(days=VACATION_MAX_DAYS):
        raise HTTPException(400, f"Vacation window may be at most {VACATION_MAX_DAYS} days")

    await _write_vacation(req.start or "", cast("str", req.end), True)
    await _vacation_changed()
    return await build_vacation_status()


@router.delete(
    "/vacation",
    summary="Cancel Vacation",
    description="Clear the vacation window and switch the Home Assistant vacation entity off.",
)
async def cancel_vacation() -> dict[str, Any]:
    config = load_yaml("config.yaml")
    entity_id = _vacation_entity(config)
    ha_state = await _read_vacation_ha_state(entity_id)
    turn_off = False
    if entity_id and ha_state in ("on", "true", "yes", "1"):
        domain = entity_id.split(".", 1)[0]
        if domain not in VACATION_SWITCHABLE_DOMAINS:
            raise HTTPException(
                409,
                f"Vacation is on in Home Assistant via {entity_id}, which Darkstar cannot "
                "switch off; turn it off in Home Assistant.",
            )
        turn_off = True

    if turn_off and entity_id:
        from backend.core.ha_client import get_ha_action_client

        ha = get_ha_action_client()
        if ha is None:
            raise HTTPException(503, "Home Assistant is not configured; cannot switch off vacation")
        try:
            await ha.call_service(entity_id.split(".", 1)[0], "turn_off", entity_id)
        except Exception as exc:
            logger.error("Failed to switch off vacation entity %s: %s", entity_id, exc)
            raise HTTPException(502, f"Could not switch off {entity_id} in Home Assistant") from exc

    await _write_vacation("", "", False)
    await _vacation_changed()
    return await build_vacation_status(ha_state_override="off" if turn_off else None)

"""GET/POST/DELETE /api/water/vacation."""

import time
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
import pytz
from fastapi import HTTPException
from ruamel.yaml import YAML

from backend.api.routers import water as water_router
from backend.api.routers.water import (
    VacationRequest,
    cancel_vacation,
    get_vacation,
    set_vacation,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
TZ = pytz.timezone("Europe/Stockholm")
ENTITY = "input_boolean.vacation"


def _local(delta: timedelta) -> str:
    return (datetime.now(TZ) + delta).strftime("%Y-%m-%dT%H:%M")


@pytest.fixture
def workspace(tmp_path, monkeypatch):
    """A config.yaml copy of the template, with the HA read and replan stubbed."""
    monkeypatch.chdir(tmp_path)
    text = (REPO_ROOT / "config.default.yaml").read_text(encoding="utf-8")
    (tmp_path / "config.yaml").write_text(text, encoding="utf-8")
    state = {"value": None}

    async def fake_state(_entity):
        return {"state": state["value"]} if state["value"] is not None else None

    replan = MagicMock()
    emit = AsyncMock()
    with (
        patch("backend.core.ha_client.get_ha_entity_state", side_effect=fake_state),
        patch("backend.services.scheduler_service.request_replan", replan),
        patch("backend.core.websockets.ws_manager.emit", emit),
    ):
        yield SimpleWorkspace(tmp_path, state, replan, emit)


class SimpleWorkspace:
    def __init__(self, path, ha_state, replan, emit):
        self.path = path
        self.ha_state = ha_state
        self.replan = replan
        self.emit = emit

    def set_entity(self, entity):
        yaml = YAML()
        data = yaml.load((self.path / "config.yaml").read_text())
        data["input_sensors"]["vacation_mode"] = entity
        with (self.path / "config.yaml").open("w") as handle:
            yaml.dump(data, handle)

    def vacation(self):
        data = YAML().load((self.path / "config.yaml").read_text())
        return data["water_heating"]["vacation_mode"]


@pytest.mark.asyncio
async def test_status_inactive_by_default(workspace):
    status = await get_vacation()
    assert status["active"] is False and status["scheduled"] is False
    assert status["source"] is None and status["start"] is None and status["end"] is None


@pytest.mark.asyncio
async def test_schedule_future_window_is_scheduled_and_replans(workspace):
    start, end = _local(timedelta(days=1)), _local(timedelta(days=5))
    status = await set_vacation(VacationRequest(start=start, end=end))
    assert status["scheduled"] is True and status["active"] is False
    assert status["start"] == start and status["end"] == end
    vacation = workspace.vacation()
    assert vacation["enabled"] is True and vacation["start"] == start and vacation["end"] == end
    workspace.replan.assert_called_once()
    assert workspace.emit.await_args.args[0] == "vacation_updated"


@pytest.mark.asyncio
async def test_schedule_starting_now_is_active_ui(workspace):
    status = await set_vacation(
        VacationRequest(start=_local(timedelta(minutes=-1)), end=_local(timedelta(days=2)))
    )
    assert status["active"] is True and status["source"] == "ui"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "body",
    [
        VacationRequest(end=_local(timedelta(days=-1))),
        VacationRequest(),
        VacationRequest(end="not-a-date"),
        VacationRequest(start=_local(timedelta(days=3)), end=_local(timedelta(days=2))),
        VacationRequest(end=_local(timedelta(days=400))),
    ],
)
async def test_invalid_windows_are_400_and_config_unchanged(workspace, body):
    before = (workspace.path / "config.yaml").read_text()
    with pytest.raises(HTTPException) as exc:
        await set_vacation(body)
    assert exc.value.status_code == 400
    assert (workspace.path / "config.yaml").read_text() == before
    workspace.replan.assert_not_called()


@pytest.mark.asyncio
async def test_cancel_ui_window_clears_it(workspace):
    await set_vacation(VacationRequest(end=_local(timedelta(days=3))))
    time.sleep(0.05)  # load_yaml caches by mtime; keep the two writes apart
    workspace.replan.reset_mock()
    status = await cancel_vacation()
    assert status["active"] is False
    vacation = workspace.vacation()
    assert vacation["enabled"] is False and vacation["start"] == "" and vacation["end"] == ""
    workspace.replan.assert_called_once()


@pytest.mark.asyncio
async def test_cancel_ha_window_turns_entity_off(workspace):
    workspace.set_entity(ENTITY)
    workspace.ha_state["value"] = "on"
    status = await get_vacation()
    assert status["active"] is True and status["source"] == "ha"
    assert status["ha_controllable"] is True and status["ha_entity_id"] == ENTITY

    ha = MagicMock()
    ha.call_service = AsyncMock(return_value=True)
    with patch("backend.core.ha_client.get_ha_action_client", return_value=ha):
        result = await cancel_vacation()
    ha.call_service.assert_awaited_once_with("input_boolean", "turn_off", ENTITY)
    assert result["active"] is False and result["ha_state"] == "off"


@pytest.mark.asyncio
async def test_cancel_read_only_entity_is_409_and_nothing_changes(workspace):
    workspace.set_entity("binary_sensor.vacation")
    workspace.ha_state["value"] = "on"
    ha = MagicMock()
    ha.call_service = AsyncMock()
    with (
        patch("backend.core.ha_client.get_ha_action_client", return_value=ha),
        pytest.raises(HTTPException) as exc,
    ):
        await cancel_vacation()
    assert exc.value.status_code == 409
    assert "binary_sensor.vacation" in exc.value.detail
    ha.call_service.assert_not_called()
    workspace.replan.assert_not_called()
    assert (await get_vacation())["ha_controllable"] is False


def test_router_module_exposes_paths():
    paths = {(r.path, tuple(sorted(r.methods))) for r in water_router.router.routes}
    assert ("/api/water/vacation", ("GET",)) in paths
    assert ("/api/water/vacation", ("POST",)) in paths
    assert ("/api/water/vacation", ("DELETE",)) in paths

"""executor.notifications.on_vacation_change: config, dispatcher gate and engine ticks."""

from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
import pytz
import yaml

from executor.actions import ActionDispatcher
from executor.config import NotificationConfig, load_executor_config
from executor.engine import ExecutorEngine

REPO_ROOT = Path(__file__).resolve().parents[2]
TZ = pytz.timezone("Europe/Stockholm")


def test_default_true_in_dataclass_and_template(tmp_path):
    assert NotificationConfig().on_vacation_change is True
    template = yaml.safe_load((REPO_ROOT / "config.default.yaml").read_text(encoding="utf-8"))
    assert template["executor"]["notifications"]["on_vacation_change"] is True
    template["executor"]["notifications"]["on_vacation_change"] = False
    path = tmp_path / "config.yaml"
    path.write_text(yaml.safe_dump(template), encoding="utf-8")
    assert load_executor_config(str(path)).notifications.on_vacation_change is False


def _dispatcher(flag: bool):
    dispatcher = ActionDispatcher.__new__(ActionDispatcher)
    dispatcher.config = SimpleNamespace(notifications=NotificationConfig(on_vacation_change=flag))
    dispatcher._send_notification = AsyncMock()
    return dispatcher


@pytest.mark.asyncio
async def test_dispatcher_texts():
    dispatcher = _dispatcher(True)
    await dispatcher.notify_vacation_change(True, "2026-12-30T18:00")
    await dispatcher.notify_vacation_change(False)
    texts = [call.args[0] for call in dispatcher._send_notification.await_args_list]
    assert texts == ["Vacation mode started (until 2026-12-30T18:00)", "Vacation mode ended"]


@pytest.mark.asyncio
async def test_dispatcher_flag_off_sends_nothing():
    dispatcher = _dispatcher(False)
    await dispatcher.notify_vacation_change(True, "2026-12-30T18:00")
    await dispatcher.notify_vacation_change(False)
    dispatcher._send_notification.assert_not_called()


def _engine(vacation: dict):
    engine = ExecutorEngine.__new__(ExecutorEngine)
    engine.config = SimpleNamespace(timezone="Europe/Stockholm")
    engine._full_config = {
        "timezone": "Europe/Stockholm",
        "water_heating": {"vacation_mode": vacation},
    }
    engine._vacation_active = None
    engine.ha_client = None
    engine.dispatcher = MagicMock()
    engine.dispatcher.notify_vacation_change = AsyncMock()
    return engine


@pytest.mark.asyncio
async def test_first_tick_sets_baseline_without_notifying():
    engine = _engine({"enabled": True, "start": "", "end": "2099-01-01T00:00"})
    await engine._check_vacation_change(TZ.localize(datetime(2026, 12, 21, 12, 0)))
    engine.dispatcher.notify_vacation_change.assert_not_called()
    assert engine._vacation_active is True


@pytest.mark.asyncio
async def test_window_start_and_end_notify_once_each():
    engine = _engine({"enabled": True, "start": "2026-12-22T08:00", "end": "2026-12-24T18:00"})
    notify = engine.dispatcher.notify_vacation_change
    await engine._check_vacation_change(TZ.localize(datetime(2026, 12, 21, 12, 0)))
    await engine._check_vacation_change(TZ.localize(datetime(2026, 12, 22, 8, 0)))
    notify.assert_awaited_once_with(True, "2026-12-24T18:00")
    await engine._check_vacation_change(TZ.localize(datetime(2026, 12, 23, 8, 0)))
    assert notify.await_count == 1
    await engine._check_vacation_change(TZ.localize(datetime(2026, 12, 24, 18, 0)))
    assert notify.await_args.args == (False, None)
    assert notify.await_count == 2

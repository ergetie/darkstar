import asyncio
import logging
import os
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
import yaml

from backend.services.recorder_service import RecorderService

MODULE = "backend.services.recorder_service"


@pytest.fixture(autouse=True)
def config_path(tmp_path, monkeypatch):
    """Point the recorder at a tmp config.yaml (absent unless a test writes it)."""
    path = tmp_path / "config.yaml"
    monkeypatch.setattr(f"{MODULE}.CONFIG_PATH", path)
    return path


@pytest.mark.asyncio
async def test_recorder_service_start_stop_manage_background_task():
    service = RecorderService()

    with patch.object(service, "_loop", new_callable=AsyncMock) as loop:
        await service.start()
        assert service.status.running is True
        assert service._task is not None
        await asyncio.sleep(0)

        await service.stop()

    assert service.status.running is False
    assert service._task is None
    loop.assert_awaited_once()


@pytest.mark.asyncio
async def test_record_with_retry_succeeds_on_second_attempt():
    service = RecorderService()
    service._config = {"ok": True}
    service._disaggregator = MagicMock()

    with (
        patch("backend.services.recorder_service.asyncio.sleep", new_callable=AsyncMock) as sleep,
        patch(
            "backend.services.recorder_service.record_observation_from_current_state",
            new_callable=AsyncMock,
            side_effect=[RuntimeError("first"), None],
        ) as record,
    ):
        result = await service._record_with_retry()

    assert result is True
    assert record.await_count == 2
    assert service.status.last_record_at is not None
    sleep.assert_any_await(5)
    sleep.assert_any_await(3)


@pytest.mark.asyncio
async def test_loop_runs_startup_backfills_then_sleeps_and_records():
    service = RecorderService()
    service._running = True

    calls: list[str] = []

    async def record_once() -> bool:
        calls.append("record")
        service._running = False
        return True

    async def sleep_once() -> None:
        calls.append("sleep")

    with (
        patch.object(service, "_load_config", return_value={"loaded": True}),
        patch("backend.services.recorder_service.BackfillEngine") as backfill_cls,
        patch(
            "backend.services.recorder_service.backfill_missing_prices", new_callable=AsyncMock
        ) as price_backfill,
        patch("backend.services.recorder_service.LoadDisaggregator") as disaggregator_cls,
        patch.object(
            service, "_record_with_retry", new_callable=AsyncMock, side_effect=record_once
        ) as record,
        patch.object(
            service, "_sleep_until_next_quarter", new_callable=AsyncMock, side_effect=sleep_once
        ) as sleep_to_boundary,
    ):
        backfill_cls.return_value.run = AsyncMock()
        await service._loop()

    backfill_cls.return_value.run.assert_awaited_once()
    price_backfill.assert_awaited_once()
    disaggregator_cls.assert_called_once_with({"loaded": True})
    record.assert_awaited_once()
    sleep_to_boundary.assert_awaited_once()
    assert calls == ["sleep", "record"]


@pytest.mark.asyncio
async def test_start_removes_obsolete_state_file(tmp_path, caplog):
    state_file = tmp_path / "recorder_state.json"
    state_file.write_text("{}", encoding="utf-8")
    service = RecorderService()

    with (
        patch("backend.services.recorder_service.OBSOLETE_STATE_FILE", state_file),
        patch.object(service, "_loop", new_callable=AsyncMock),
        caplog.at_level(logging.INFO, logger="darkstar.services.recorder"),
    ):
        await service.start()
        await service.stop()

    assert not state_file.exists()
    assert any("Removed obsolete recorder state file" in r.getMessage() for r in caplog.records)


@pytest.mark.asyncio
async def test_start_without_state_file_is_silent(tmp_path, caplog):
    service = RecorderService()

    with (
        patch("backend.services.recorder_service.OBSOLETE_STATE_FILE", tmp_path / "missing.json"),
        patch.object(service, "_loop", new_callable=AsyncMock),
        caplog.at_level(logging.INFO, logger="darkstar.services.recorder"),
    ):
        await service.start()
        await service.stop()

    assert not any("obsolete" in r.getMessage().lower() for r in caplog.records)
    assert not any(r.levelno >= logging.WARNING for r in caplog.records)


# --- Config reload: changed config.yaml applies to the next slot ---------------------


def _write(path, config: dict, mtime_ns: int) -> None:
    path.write_text(yaml.safe_dump(config), encoding="utf-8")
    os.utime(path, ns=(mtime_ns, mtime_ns))


def _service_with(config: dict, mtime_ns: int | None = None) -> tuple[RecorderService, MagicMock]:
    service = RecorderService()
    service._config = config
    service._config_mtime_ns = mtime_ns
    original = MagicMock(name="startup_disaggregator")
    service._disaggregator = original
    return service, original


OLD = {"input_sensors": {"load_power": "sensor.a"}, "ev_chargers": []}
NEW = {
    "input_sensors": {"load_power": "sensor.b"},
    "ev_chargers": [{"id": "ev1", "enabled": True, "sensor": "sensor.ev"}],
}
T1 = 1_700_000_000_000_000_000
T2 = T1 + 1_000_000_000
T3 = T2 + 1_000_000_000


def test_reload_changed_mtime_and_content_rebuilds_disaggregator(config_path):
    _write(config_path, NEW, T2)
    service, original = _service_with(OLD, T1)

    with patch(f"{MODULE}.LoadDisaggregator") as disaggregator_cls:
        service.reload_config_if_changed()

    assert service._config == NEW
    disaggregator_cls.assert_called_once_with(NEW)
    assert service._disaggregator is disaggregator_cls.return_value
    assert service._disaggregator is not original
    assert service._config_mtime_ns == T2


def test_reload_unchanged_mtime_does_not_parse(config_path):
    _write(config_path, NEW, T1)
    service, original = _service_with(OLD, T1)

    with (
        patch.object(service, "_read_config") as load,
        patch(f"{MODULE}.LoadDisaggregator") as disaggregator_cls,
    ):
        service.reload_config_if_changed()

    load.assert_not_called()
    disaggregator_cls.assert_not_called()
    assert service._config == OLD
    assert service._disaggregator is original


def test_reload_changed_mtime_same_content_stores_mtime_only(config_path):
    _write(config_path, OLD, T2)
    service, original = _service_with(dict(OLD), T1)

    with patch(f"{MODULE}.LoadDisaggregator") as disaggregator_cls:
        service.reload_config_if_changed()
    disaggregator_cls.assert_not_called()
    assert service._disaggregator is original
    assert service._config_mtime_ns == T2

    with patch.object(service, "_read_config") as load:
        service.reload_config_if_changed()
    load.assert_not_called()


@pytest.mark.parametrize(
    ("content", "reason"),
    [
        ("key: [unclosed", "line 1"),
        ("", "file is empty"),
        ("- just\n- a list\n", "expected a mapping, got list"),
    ],
)
def test_reload_invalid_file_keeps_config_warns_once_then_retries(
    config_path, caplog, content, reason
):
    service, original = _service_with(OLD, T1)
    config_path.write_text(content, encoding="utf-8")
    os.utime(config_path, ns=(T2, T2))

    with (
        patch(f"{MODULE}.LoadDisaggregator") as disaggregator_cls,
        caplog.at_level(logging.WARNING, logger="darkstar.services.recorder"),
    ):
        service.reload_config_if_changed()
        service.reload_config_if_changed()

        assert service._config == OLD
        assert service._disaggregator is original
        assert service._config_mtime_ns == T1
        disaggregator_cls.assert_not_called()
        warnings = [r for r in caplog.records if r.levelno >= logging.WARNING]
        assert len(warnings) == 1
        assert "keeps its previous configuration" in warnings[0].getMessage()
        assert reason in warnings[0].getMessage()

        _write(config_path, NEW, T3)
        service.reload_config_if_changed()

    assert service._config == NEW
    assert service._disaggregator is disaggregator_cls.return_value
    assert service._config_mtime_ns == T3


def test_reload_missing_file_keeps_config_warns_once(caplog):
    service, original = _service_with(OLD, T1)

    with caplog.at_level(logging.WARNING, logger="darkstar.services.recorder"):
        service.reload_config_if_changed()
        service.reload_config_if_changed()

    assert service._config == OLD
    assert service._disaggregator is original
    warnings = [r for r in caplog.records if r.levelno >= logging.WARNING]
    assert len(warnings) == 1
    assert "No such file" in warnings[0].getMessage()


@pytest.mark.asyncio
async def test_record_with_retry_uses_reloaded_config_snapshot_for_all_attempts(config_path):
    _write(config_path, NEW, T2)
    service, _original = _service_with(OLD, T1)

    with (
        patch(f"{MODULE}.LoadDisaggregator") as disaggregator_cls,
        patch(f"{MODULE}.asyncio.sleep", new_callable=AsyncMock),
        patch(
            f"{MODULE}.record_observation_from_current_state",
            new_callable=AsyncMock,
            side_effect=[RuntimeError("first"), None],
        ) as record,
    ):
        assert await service._record_with_retry() is True

    new_disaggregator = disaggregator_cls.return_value
    assert record.await_count == 2
    for call in record.await_args_list:
        assert call.args[0] == NEW
        assert call.args[1] is new_disaggregator


@pytest.mark.asyncio
async def test_loop_startup_records_mtime_so_first_slot_does_not_reparse(config_path):
    _write(config_path, OLD, T1)
    service = RecorderService()
    service._running = True

    async def first_slot() -> bool:
        with patch.object(service, "_read_config") as load:
            service.reload_config_if_changed()
        load.assert_not_called()
        service._running = False
        return True

    with (
        patch(f"{MODULE}.BackfillEngine") as backfill_cls,
        patch(f"{MODULE}.backfill_missing_prices", new_callable=AsyncMock),
        patch(f"{MODULE}.LoadDisaggregator") as disaggregator_cls,
        patch.object(service, "_record_with_retry", new_callable=AsyncMock, side_effect=first_slot),
        patch.object(service, "_sleep_until_next_quarter", new_callable=AsyncMock),
    ):
        backfill_cls.return_value.run = AsyncMock()
        await service._loop()

    assert service._config_mtime_ns == T1
    assert service._config == OLD
    disaggregator_cls.assert_called_once_with(OLD)

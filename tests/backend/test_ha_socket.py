import json
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

import backend.ha_socket as ha_socket
from backend.ha_socket import HAWebSocketClient

CONFIG = {
    "input_sensors": {
        "battery_soc": "sensor.soc",
        "pv_power": "sensor.pv",
    },
    "system": {"grid_meter_type": "net"},
}


@pytest.fixture(autouse=True)
def _default_ha_secrets():
    """connect() re-reads credentials on every attempt; never touch the real secrets.yaml."""
    with patch(
        "backend.ha_socket.load_home_assistant_config",
        return_value={"url": "http://ha.local", "token": "token"},
    ):
        yield


class FakeWebSocket:
    def __init__(self, messages: list[dict[str, object]], client: HAWebSocketClient):
        self.messages = [json.dumps(message) for message in messages]
        self.client = client
        self.sent: list[dict[str, object]] = []

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    async def send(self, payload: str):
        self.sent.append(json.loads(payload))

    async def recv(self) -> str:
        if not self.messages:
            self.client.running = False
            return json.dumps({"type": "noop"})
        return self.messages.pop(0)


def make_client() -> HAWebSocketClient:
    with (
        patch(
            "backend.ha_socket.load_home_assistant_config",
            return_value={"url": "http://ha.local", "token": "token"},
        ),
        patch("backend.ha_socket.load_yaml", return_value=CONFIG),
    ):
        return HAWebSocketClient()


def test_monitored_entities_are_loaded_from_config():
    client = make_client()

    assert client.url == "ws://ha.local/api/websocket"
    assert client.token == "token"
    assert client.monitored_entities == {"sensor.soc": "soc", "sensor.pv": "pv_kw"}


@pytest.mark.asyncio
async def test_connect_authenticates_subscribes_and_handles_messages():
    client = make_client()
    client.running = True
    messages = [
        {"type": "auth_required"},
        {"type": "auth_ok"},
        {
            "id": 2,
            "type": "result",
            "result": [
                {
                    "entity_id": "sensor.soc",
                    "state": "55",
                    "attributes": {"unit_of_measurement": "%"},
                }
            ],
        },
        {
            "type": "event",
            "event": {
                "event_type": "state_changed",
                "data": {
                    "entity_id": "sensor.pv",
                    "new_state": {"state": "1200", "attributes": {"unit_of_measurement": "W"}},
                },
            },
        },
    ]
    fake_ws = FakeWebSocket(messages, client)

    with (
        patch("backend.ha_socket.websockets.connect", return_value=fake_ws),
        patch("backend.events.emit_live_metrics") as emit_live_metrics,
        # _sync_ev_schedules_on_startup (called from the get_states handler)
        # reads config.yaml fresh — keep it mocked so it never touches the
        # real config or the real EV state file.
        patch("backend.ha_socket.load_yaml", return_value=CONFIG),
    ):
        await client.connect()

    assert fake_ws.sent[0] == {"type": "auth", "access_token": "token"}
    assert fake_ws.sent[1]["type"] == "subscribe_events"
    assert fake_ws.sent[2] == {"id": 2, "type": "get_states"}
    assert {"soc": 55.0} in [call.args[0] for call in emit_live_metrics.call_args_list]
    assert {"pv_kw": 1.2} in [call.args[0] for call in emit_live_metrics.call_args_list]
    assert client.stats["messages_received"] >= 3
    assert client.stats["metrics_emitted"] == 2


@pytest.mark.asyncio
async def test_unmonitored_entity_is_never_logged_or_handled(caplog):
    client = make_client()
    client.running = True

    def event(entity_id: str, state: str) -> dict[str, object]:
        return {
            "type": "event",
            "event": {
                "event_type": "state_changed",
                "data": {
                    "entity_id": entity_id,
                    "new_state": {"state": state, "attributes": {}},
                },
            },
        }

    messages = [
        {"type": "auth_required"},
        {"type": "auth_ok"},
        event("device_tracker.phone", "not_home_secret"),
        event("sensor.pv", "1200"),
    ]
    fake_ws = FakeWebSocket(messages, client)

    with (
        patch("backend.ha_socket.websockets.connect", return_value=fake_ws),
        patch.object(client, "_handle_state_change") as handler,
        caplog.at_level("DEBUG"),
    ):
        await client.connect()

    assert "device_tracker.phone" not in caplog.text
    assert "not_home_secret" not in caplog.text
    handler.assert_called_once()
    assert handler.call_args.args[0] == "sensor.pv"


@pytest.mark.asyncio
async def test_connect_retries_after_socket_error():
    client = make_client()
    client.running = True
    fake_ws = FakeWebSocket(
        [
            {"type": "auth_required"},
            {"type": "auth_ok"},
        ],
        client,
    )

    with (
        patch(
            "backend.ha_socket.websockets.connect",
            side_effect=[RuntimeError("boom"), fake_ws],
        ) as connect,
        patch("backend.ha_socket.asyncio.sleep", new_callable=AsyncMock) as sleep,
    ):
        await client.connect()

    assert connect.call_count == 2
    sleep.assert_awaited_once_with(5)


def _client_for(system: dict) -> HAWebSocketClient:
    config = {
        **CONFIG,
        "system": {"grid_meter_type": "net"} | system,
        "water_heaters": [{"id": "wh1", "enabled": True, "name": "Tank", "sensor": "sensor.wh"}],
    }
    with (
        patch(
            "backend.ha_socket.load_home_assistant_config",
            return_value={"url": "http://ha.local", "token": "token"},
        ),
        patch("backend.ha_socket.load_yaml", return_value=config),
    ):
        return HAWebSocketClient()


def test_missing_water_flag_defaults_to_true_and_maps_heater_sensor():
    client = _client_for({})
    assert client.monitored_entities["sensor.wh"] == "water_kw_0"
    assert client.water_heater_configs == [{"index": 0, "name": "Tank"}]


def test_water_flag_off_maps_no_heater_sensors():
    client = _client_for({"has_water_heater": False})
    assert "sensor.wh" not in client.monitored_entities
    assert client.water_heater_configs == []


def _auth_then_stop(client, reply):
    return FakeWebSocket([{"type": "auth_required"}, reply], client)


@pytest.mark.asyncio
async def test_connect_retries_after_auth_rejection_and_keeps_running(caplog):
    client = make_client()
    client.running = True
    rejected = _auth_then_stop(client, {"type": "auth_invalid", "message": "Invalid token"})
    accepted = _auth_then_stop(client, {"type": "auth_ok"})
    seen_errors = []

    async def fake_sleep(_seconds):
        seen_errors.append(client.last_auth_error)

    with (
        patch("backend.ha_socket.websockets.connect", side_effect=[rejected, accepted]) as connect,
        patch("backend.ha_socket.asyncio.sleep", new=fake_sleep),
        caplog.at_level("DEBUG", logger="backend.ha_socket"),
    ):
        await client.connect()

    assert connect.call_count == 2
    assert seen_errors[0]["type"] == "auth_invalid"
    assert seen_errors[0]["message"] == "Invalid token"
    assert client.last_auth_error is None  # cleared by auth_ok
    rejection_logs = [r.getMessage() for r in caplog.records if "rejected" in r.getMessage()]
    assert rejection_logs
    assert not any("access_token" in m for m in rejection_logs)


@pytest.mark.asyncio
async def test_repeated_auth_rejection_logs_error_once_then_warning(caplog):
    client = make_client()
    client.running = True
    attempts = [_auth_then_stop(client, {"type": "auth_invalid"}) for _ in range(3)]
    sleeps = 0

    async def fake_sleep(_seconds):
        nonlocal sleeps
        sleeps += 1
        if sleeps >= 3:
            client.running = False

    with (
        patch("backend.ha_socket.websockets.connect", side_effect=attempts),
        patch.object(client, "_interruptible_sleep", new=fake_sleep),
        caplog.at_level("DEBUG", logger="darkstar.ha_socket"),
    ):
        await client.connect()

    levels = [r.levelname for r in caplog.records if "authentication rejected" in r.getMessage()]
    assert levels[0] == "ERROR"
    assert levels == ["ERROR", "WARNING", "WARNING"]


def test_unchanged_config_reload_logs_info_once_and_never_the_token(caplog):
    client = make_client()
    secrets = {"url": "http://reload-test.local", "token": "super-secret-token"}
    with (
        patch("backend.ha_socket.load_home_assistant_config", return_value=secrets),
        caplog.at_level("DEBUG", logger="darkstar.ha_socket"),
    ):
        client._load_config()  # signature differs from make_client's token: INFO
        client._load_config()  # unchanged: DEBUG
        client._load_config()
        secrets["token"] = "another-secret-token"
        client._load_config()  # changed: INFO again

    loaded = [r for r in caplog.records if "HA config loaded" in r.getMessage() and "reload-test" in r.getMessage()]
    assert [r.levelname for r in loaded] == ["INFO", "DEBUG", "DEBUG", "INFO"]
    assert "secret-token" not in caplog.text


async def _collect_delays(client, side_effect, rounds):
    delays: list[float] = []

    async def fake_wait(seconds):
        delays.append(seconds)
        if len(delays) >= rounds:
            client.running = False

    client.running = True
    with (
        patch("backend.ha_socket.websockets.connect", side_effect=side_effect),
        patch.object(client, "_interruptible_sleep", new=fake_wait),
    ):
        await client.connect()
    return delays


@pytest.mark.asyncio
async def test_network_backoff_doubles_and_caps_at_60():
    client = make_client()
    delays = await _collect_delays(client, RuntimeError("down"), 6)
    assert delays == [5, 10, 20, 40, 60, 60]


@pytest.mark.asyncio
async def test_auth_backoff_doubles_and_caps_at_300():
    client = make_client()
    replies = [
        _auth_then_stop(client, {"type": "auth_invalid"}) for _ in range(8)
    ]
    delays = await _collect_delays(client, replies, 8)
    assert delays == [5, 10, 20, 40, 80, 160, 300, 300]


@pytest.mark.asyncio
async def test_backoff_resets_after_successful_auth():
    client = make_client()
    ok_then_drop = FakeWebSocket([{"type": "auth_required"}, {"type": "auth_ok"}], client)

    effects = [
        RuntimeError("a"),
        RuntimeError("b"),
        RuntimeError("c"),
        ok_then_drop,
        RuntimeError("d"),
    ]
    ok_then_drop.recv = AsyncMock(
        side_effect=[
            json.dumps({"type": "auth_required"}),
            json.dumps({"type": "auth_ok"}),
            RuntimeError("link dropped"),
        ]
    )
    delays = await _collect_delays(client, effects, 5)
    assert delays == [5, 10, 20, 5, 10]


@pytest.mark.asyncio
async def test_interruptible_sleep_stops_after_stop_requested():
    client = make_client()
    client.running = True
    calls = []

    async def fake_sleep(seconds):
        calls.append(seconds)
        client.stop()

    with patch("backend.ha_socket.asyncio.sleep", new=fake_sleep):
        await client._interruptible_sleep(300)

    assert calls == [ha_socket._STOP_POLL_SECONDS]


@pytest.mark.asyncio
async def test_no_reconnect_attempt_when_stopped_during_wait():
    client = make_client()
    client.running = True

    async def stopping_sleep(_seconds):
        client.stop()

    with (
        patch("backend.ha_socket.websockets.connect", side_effect=RuntimeError("down")) as connect,
        patch("backend.ha_socket.asyncio.sleep", new=stopping_sleep),
    ):
        await client.connect()

    assert connect.call_count == 1


@pytest.mark.asyncio
async def test_credentials_are_reloaded_before_each_attempt():
    client = make_client()
    client.running = True
    first = _auth_then_stop(client, {"type": "auth_invalid"})
    second = _auth_then_stop(client, {"type": "auth_ok"})

    with (
        patch(
            "backend.ha_socket.load_home_assistant_config",
            side_effect=[
                {"url": "http://ha.local", "token": "token-A"},
                {"url": "http://ha.local", "token": "token-B"},
            ],
        ),
        patch("backend.ha_socket.websockets.connect", side_effect=[first, second]),
        patch("backend.ha_socket.asyncio.sleep", new_callable=AsyncMock),
    ):
        await client.connect()

    assert first.sent[0]["access_token"] == "token-A"
    assert second.sent[0]["access_token"] == "token-B"


def _fake_thread(alive: bool) -> MagicMock:
    thread = MagicMock()
    thread.is_alive.return_value = alive
    return thread


def test_status_running_dead_stopped_and_not_started():
    with patch.object(ha_socket, "_ha_client", None):
        assert ha_socket.get_ha_socket_status()["status"] == "not_started"

    client = make_client()
    with patch.object(ha_socket, "_ha_client", client):
        status = ha_socket.get_ha_socket_status()
        assert status["status"] == "stopped"

        client.running = True
        client._thread = _fake_thread(True)
        client.connected = True
        status = ha_socket.get_ha_socket_status()
        assert status["status"] == "running"
        assert status["connected"] is True
        assert status["thread_alive"] is True
        assert status["last_auth_error"] is None

        client._thread = _fake_thread(False)
        status = ha_socket.get_ha_socket_status()
        assert status["status"] == "dead"
        assert status["thread_alive"] is False

        client.last_auth_error = {"type": "auth_invalid", "message": "x", "at": "t"}
        assert ha_socket.get_ha_socket_status()["last_auth_error"]["type"] == "auth_invalid"
        assert "token" not in json.dumps(ha_socket.get_ha_socket_status()["last_auth_error"])


def test_ensure_running_restarts_dead_listener_only():
    client = make_client()
    client.running = True
    client._thread = _fake_thread(False)

    with patch("backend.ha_socket.threading.Thread") as thread_cls:
        assert client.ensure_running() is True
    thread_cls.return_value.start.assert_called_once()
    assert client._thread is thread_cls.return_value


def test_ensure_running_leaves_live_or_stopped_listener_alone():
    client = make_client()
    client.running = True
    live = _fake_thread(True)
    client._thread = live
    with patch("backend.ha_socket.threading.Thread") as thread_cls:
        assert client.ensure_running() is False
        thread_cls.assert_not_called()
    assert client._thread is live

    client.stop()
    client._thread = _fake_thread(False)
    with patch("backend.ha_socket.threading.Thread") as thread_cls:
        assert client.ensure_running() is False
        thread_cls.assert_not_called()


def test_reload_monitored_entities_revives_dead_listener():
    client = make_client()
    client.running = True
    client._thread = _fake_thread(False)
    with (
        patch("backend.ha_socket.load_yaml", return_value=CONFIG),
        patch("backend.ha_socket.threading.Thread") as thread_cls,
    ):
        client.reload_monitored_entities()
    thread_cls.return_value.start.assert_called_once()


def test_start_ha_socket_client_recovers_existing_dead_client_without_recreating():
    client = make_client()
    client.running = True
    client._thread = _fake_thread(False)
    with (
        patch.object(ha_socket, "_ha_client", client),
        patch("backend.ha_socket.HAWebSocketClient") as client_cls,
        patch("backend.ha_socket.threading.Thread") as thread_cls,
    ):
        ha_socket.start_ha_socket_client()
        client_cls.assert_not_called()
        thread_cls.return_value.start.assert_called_once()

    client._thread = _fake_thread(True)
    with (
        patch.object(ha_socket, "_ha_client", client),
        patch("backend.ha_socket.threading.Thread") as thread_cls,
    ):
        ha_socket.start_ha_socket_client()
        thread_cls.assert_not_called()

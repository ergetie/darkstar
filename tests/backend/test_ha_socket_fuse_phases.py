"""Live protection-point phase currents pushed on sensor change (fuse_phases)."""

from types import SimpleNamespace
from unittest.mock import patch

import pytest

import backend.ha_socket as ha_socket
from backend.ha_socket import HAWebSocketClient
from executor.engine import ExecutorEngine
from executor.phase_readings import parse_point_reading

NOW = "2026-12-09T12:00:00+00:00"


def _config(points, voltage=None, enabled=True, extra_sensors=None):
    sensors = {"battery_soc": "sensor.soc", "pv_power": "sensor.pv", **(extra_sensors or {})}
    if voltage:
        sensors.update({f"grid_voltage_l{i}": e for i, e in voltage.items()})
    return {
        "input_sensors": sensors,
        "system": {"grid_meter_type": "net", "grid": {"main_fuse_a": 20, "nominal_voltage_v": 230}},
        "load_balancing": {"enabled": enabled, "protection_points": points},
    }


def _point(point_id, sensors, **extra):
    return {
        "id": point_id,
        "position": "house",
        "rating_a": 25,
        "phase_sensors": dict(zip(("l1", "l2", "l3"), sensors, strict=True)),
        **extra,
    }


POINTS = [
    _point("main", ["sensor.l1", "sensor.l2", "sensor.l3"]),
    # Shares sensor.l1 with "main" and reads import as negative.
    _point("house", ["sensor.l1", "sensor.h2", "sensor.h3"], phase_sign="import_negative"),
]


def _client(config) -> HAWebSocketClient:
    with (
        patch(
            "backend.ha_socket.load_home_assistant_config",
            return_value={"url": "http://ha.local", "token": "token"},
        ),
        patch("backend.ha_socket.load_yaml", return_value=config),
    ):
        return HAWebSocketClient()


def _state(value, unit="W", reported=NOW):
    return {
        "state": str(value),
        "last_reported": reported,
        "attributes": {"unit_of_measurement": unit} if unit else {},
    }


def _push(client, entity, state):
    with patch("backend.events.emit_live_metrics") as emit:
        client._handle_state_change(entity, state)
    return [call.args[0]["fuse_phases"] for call in emit.call_args_list]


def test_phase_and_voltage_sensors_are_monitored_without_clobbering_other_keys():
    config = _config(POINTS, voltage={1: "sensor.v1"}, extra_sensors={"load_power": "sensor.l1"})
    client = _client(config)

    mapped = client.monitored_entities
    assert mapped["sensor.l2"] == "fuse_phase"
    assert mapped["sensor.h3"] == "fuse_phase"
    assert mapped["sensor.v1"] == "fuse_voltage"
    # sensor.l1 is also the load sensor: it keeps that key and is still tracked for phases.
    assert mapped["sensor.l1"] == "load_kw"
    assert "sensor.l1" in client._fuse_cfg.phase_entities


def test_disabled_balancer_or_no_points_monitors_nothing_extra():
    assert "sensor.l2" not in _client(_config(POINTS, enabled=False)).monitored_entities
    assert _client(_config([])).monitored_entities == {"sensor.soc": "soc", "sensor.pv": "pv_kw"}


def test_power_sensor_converts_to_amps_with_nominal_voltage():
    client = _client(_config(POINTS))

    (push,) = _push(client, "sensor.l2", _state(2300))

    assert push["points"]["main"] == {"2": pytest.approx(10.0)}
    assert push["sampled_at"]


def test_measured_voltage_is_used_when_configured():
    client = _client(_config(POINTS, voltage={2: "sensor.v2"}))
    assert _push(client, "sensor.v2", _state(200, "V"))  # voltage alone: no phase yet

    (push,) = _push(client, "sensor.l2", _state(2000))

    assert push["points"]["main"]["2"] == pytest.approx(10.0)  # 2000 W / 200 V, not / 230 V


def test_voltage_change_recomputes_every_point():
    client = _client(_config(POINTS, voltage={2: "sensor.v2"}))
    _push(client, "sensor.v2", _state(200, "V"))
    _push(client, "sensor.l2", _state(2000))
    _push(client, "sensor.h2", _state(-2000))  # import_negative

    (push,) = _push(client, "sensor.v2", _state(250, "V"))

    assert push["points"]["main"]["2"] == pytest.approx(8.0)
    assert push["points"]["house"]["2"] == pytest.approx(8.0)


def test_shared_entity_updates_every_point_using_it_with_its_own_sign():
    client = _client(_config(POINTS))

    (push,) = _push(client, "sensor.l1", _state(2300))
    assert push["points"]["main"] == {"1": pytest.approx(10.0)}
    assert push["points"]["house"] == {"1": 0.0}  # import_negative: +2300 W reads as export

    (push,) = _push(client, "sensor.l1", _state(-2300))
    assert push["points"]["main"] == {"1": 0.0}
    assert push["points"]["house"] == {"1": pytest.approx(10.0)}


def test_push_carries_every_point_so_the_shallow_cache_merge_keeps_them():
    client = _client(_config(POINTS))
    _push(client, "sensor.l2", _state(2300))

    (push,) = _push(client, "sensor.h2", _state(-4600))

    assert set(push["points"]) == {"main", "house"}
    assert push["points"]["main"]["2"] == pytest.approx(10.0)


def test_amps_sensor_and_unavailable_state():
    client = _client(_config(POINTS))

    (push,) = _push(client, "sensor.l3", _state(7.5, "A"))
    assert push["points"]["main"] == {"3": 7.5}

    (push,) = _push(client, "sensor.l3", _state("unavailable", "A"))
    assert push["points"]["main"] == {}  # no reading: the tick status keeps its value


def test_conversion_is_the_balancers_own_function():
    # One implementation: the engine's tick parser delegates to the same function.
    assert ha_socket.parse_point_reading is parse_point_reading
    client = _client(_config(POINTS, voltage={1: "sensor.v1"}))
    states = {"sensor.l1": _state(-1150), "sensor.v1": _state(230.0, "V")}
    for entity, state in states.items():
        _push(client, entity, state)

    point = client._fuse_cfg.points[1]  # house: import_negative
    results = {
        "phase_entity:sensor.l1": states["sensor.l1"],
        "grid_voltage_l1": states["sensor.v1"],
    }
    tick_reading, _ = ExecutorEngine._parse_point_reading(
        SimpleNamespace(_safe_float=lambda _e, raw: float(raw)),
        point,
        results,
        {1: "sensor.v1"},
        230.0,
    )

    assert client._fuse_amps["house"]["1"] == pytest.approx(tick_reading.current_a[1])


def test_initial_states_flow_through_the_change_handler():
    client = _client(_config(POINTS))

    pushes = _push(client, "sensor.l2", _state(2300))

    assert "sensor.l2" in client.monitored_entities and pushes


def test_reload_tracks_new_points_and_reseeds_from_cached_states():
    client = _client(_config(POINTS))
    _push(client, "sensor.l1", _state(2300))
    wider = [*POINTS, _point("sub", ["sensor.l1", "sensor.s2", "sensor.s3"])]

    with (
        patch("backend.ha_socket.load_yaml", return_value=_config(wider)),
        patch.object(client, "_load_config"),
        patch.object(client, "ensure_running"),
        patch("backend.events.emit_live_metrics") as emit,
    ):
        added = client.reload_monitored_entities()

    assert {"sensor.s2", "sensor.s3"} <= added
    assert client.monitored_entities["sensor.s2"] == "fuse_phase"
    # The new point shares the already-seen sensor.l1: re-pushed without a change event.
    push = emit.call_args.args[0]["fuse_phases"]
    assert push["points"]["sub"] == {"1": pytest.approx(10.0)}


def test_reload_without_points_clears_the_cached_push():
    client = _client(_config(POINTS))
    _push(client, "sensor.l1", _state(2300))

    with (
        patch("backend.ha_socket.load_yaml", return_value=_config([])),
        patch.object(client, "_load_config"),
        patch.object(client, "ensure_running"),
        patch("backend.events.emit_live_metrics") as emit,
    ):
        client.reload_monitored_entities()

    emit.assert_called_once_with({"fuse_phases": None})
    assert "sensor.l2" not in client.monitored_entities
    assert client._fuse_states == {}


def test_push_lands_in_the_latest_metrics_cache():
    from backend import events

    client = _client(_config(POINTS))
    with (
        patch.dict(events._LATEST_METRICS, clear=True),
        patch.object(events.ws_manager, "emit_sync"),
    ):
        client._handle_state_change("sensor.l2", _state(2300))
        assert events._LATEST_METRICS["fuse_phases"]["points"]["main"]["2"] == pytest.approx(10.0)

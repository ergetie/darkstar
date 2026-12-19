"""Health warnings for the vacation entity and window."""

import yaml

from backend.health import HealthChecker


def _issues(tmp_path, config):
    path = tmp_path / "config.yaml"
    path.write_text(yaml.safe_dump({"system": {"has_water_heater": True}, **config}))
    return HealthChecker(str(path)).check_config_validity()


def _codes(issues):
    return {i.code for i in issues if i.code and i.code.startswith("VACATION")}


def test_clean_config_has_no_vacation_warning(tmp_path):
    issues = _issues(
        tmp_path,
        {
            "input_sensors": {"vacation_mode": "input_boolean.vacation"},
            "water_heating": {
                "vacation_mode": {"enabled": True, "start": "", "end": "2030-01-01T10:00"}
            },
        },
    )
    assert _codes(issues) == set()


def test_read_only_entity_warns(tmp_path):
    issues = _issues(tmp_path, {"input_sensors": {"vacation_mode": "binary_sensor.away"}})
    (issue,) = [i for i in issues if i.code == "VACATION_ENTITY_READ_ONLY"]
    assert issue.severity == "warning" and issue.entity_id == "binary_sensor.away"
    assert "cannot be turned off" in issue.message


def test_switch_entity_does_not_warn(tmp_path):
    issues = _issues(tmp_path, {"input_sensors": {"vacation_mode": "switch.vacation"}})
    assert _codes(issues) == set()


def test_unparseable_window_warns(tmp_path):
    issues = _issues(
        tmp_path, {"water_heating": {"vacation_mode": {"enabled": True, "end": "someday"}}}
    )
    assert _codes(issues) == {"VACATION_WINDOW_INVALID"}


def test_end_before_start_warns(tmp_path):
    issues = _issues(
        tmp_path,
        {
            "water_heating": {
                "vacation_mode": {
                    "enabled": True,
                    "start": "2030-01-10T10:00",
                    "end": "2030-01-01T10:00",
                }
            }
        },
    )
    assert _codes(issues) == {"VACATION_WINDOW_INVALID"}


def test_no_warning_without_water_heater(tmp_path):
    path = tmp_path / "config.yaml"
    path.write_text(
        yaml.safe_dump(
            {
                "system": {"has_water_heater": False},
                "input_sensors": {"vacation_mode": "binary_sensor.away"},
            }
        )
    )
    assert _codes(HealthChecker(str(path)).check_config_validity()) == set()

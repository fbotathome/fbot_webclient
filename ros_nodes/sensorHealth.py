import os
import time
from collections import deque

import yaml
from rclpy.qos import qos_profile_sensor_data
from rosidl_runtime_py.utilities import get_message
from std_msgs.msg import Bool, Float64

from topicProbe import rate

CONFIG_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "config", "sensors.yaml")
SILENT_S = 2.0
WINDOW_S = 5.0
VALUE_MAX_AGE_S = 5.0
MAX_STAMPS = 2000
BASE_VALUES = {"battery_voltage": Float64, "temperature": Float64, "emergency_button": Bool, "connected": Bool}


def classify(publishers, age):
    if publishers == 0:
        return "off"
    if age is None or age > SILENT_S:
        return "silent"
    return "ok"


def load_config(path=CONFIG_FILE):
    with open(path) as f:
        config = yaml.safe_load(f) or {}
    sensors = [s for s in config.get("sensors", []) if s.get("name") and (s.get("topic") or s.get("node"))]
    base = {k: v for k, v in (config.get("base") or {}).items() if k in BASE_VALUES and v}
    return sensors, base


class SensorHealth:
    def __init__(self, node, config_path=CONFIG_FILE):
        self._node = node
        try:
            self._sensors, base = load_config(config_path)
        except (OSError, yaml.YAMLError) as exc:
            node.get_logger().error(f"Sensor health disabled: {exc}")
            self._sensors, base = [], {}
        self._stamps = {s["topic"]: deque(maxlen=MAX_STAMPS) for s in self._sensors if s.get("topic")}
        self._subscribed = set()
        self._values = {}
        for key, topic in base.items():
            node.create_subscription(BASE_VALUES[key], topic, self._value_callback(key), qos_profile_sensor_data)

    def _value_callback(self, key):
        def callback(msg):
            self._values[key] = (msg.data, time.monotonic())
        return callback

    def _stamp_callback(self, topic):
        stamps = self._stamps[topic]
        return lambda _msg: stamps.append(time.monotonic())

    def _subscribe_new(self):
        pending = [t for t in self._stamps if t not in self._subscribed]
        if not pending:
            return
        types = dict(self._node.get_topic_names_and_types())
        for topic in pending:
            if not types.get(topic) or self._node.count_publishers(topic) == 0:
                continue
            try:
                msg_type = get_message(types[topic][0])
            except (AttributeError, ModuleNotFoundError, ValueError) as exc:
                self._node.get_logger().warning(f"Sensor health: cannot watch {topic}: {exc}")
                self._subscribed.add(topic)
                continue
            self._node.create_subscription(msg_type, topic, self._stamp_callback(topic), qos_profile_sensor_data,
                                           raw=True)
            self._subscribed.add(topic)

    def report(self, node_names):
        self._subscribe_new()
        now = time.monotonic()
        sensors = []
        for sensor in self._sensors:
            if sensor.get("node"):
                running = sensor["node"] in node_names
                sensors.append({"name": sensor["name"], "state": "ok" if running else "off", "hz": None})
                continue
            topic = sensor["topic"]
            stamps = self._stamps[topic]
            while stamps and now - stamps[0] > WINDOW_S:
                stamps.popleft()
            age = now - stamps[-1] if stamps else None
            hz = rate(list(stamps), [0] * len(stamps), now)[0]
            sensors.append({"name": sensor["name"], "topic": topic,
                            "state": classify(self._node.count_publishers(topic), age),
                            "hz": None if hz is None else round(hz, 1)})
        base = {}
        for key, (value, stamp) in self._values.items():
            if now - stamp <= VALUE_MAX_AGE_S:
                base[key] = round(value, 2) if isinstance(value, float) else value
        return {"sensors": sensors, "base": base}

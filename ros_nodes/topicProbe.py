import json
import math
import time
from collections import deque

from rclpy.qos import DurabilityPolicy, QoSProfile, ReliabilityPolicy
from rclpy.serialization import deserialize_message
from rosidl_runtime_py.convert import message_to_ordereddict
from rosidl_runtime_py.utilities import get_message
from std_msgs.msg import String

WATCH_TOPIC = "/fbot_webclient/topic_probe/watch"
OUT_TOPIC = "/fbot_webclient/topic_probe"
IDLE_S = 6.0
WINDOW_S = 10.0
MAX_STAMPS = 10000
MAX_WATCHED = 4
TRUNCATE = 16
MAX_MESSAGE_CHARS = 60000


def _finite(value):
    if isinstance(value, float) and not math.isfinite(value):
        return str(value)
    if isinstance(value, dict):
        return {k: _finite(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_finite(v) for v in value]
    return value


def rate(stamps, sizes, now):
    if len(stamps) < 2:
        return None, None
    span = stamps[-1] - stamps[0]
    hz = (len(stamps) - 1) / span if span > 0 else None
    elapsed = now - stamps[0]
    return hz, (sum(sizes) / elapsed if elapsed > 0 else None)


class TopicProbe:
    def __init__(self, node):
        self._node = node
        self._watched = {}
        self._pub = node.create_publisher(String, OUT_TOPIC, 10)
        node.create_subscription(String, WATCH_TOPIC, self._on_watch, 10)
        node.create_timer(1.0, self._tick)

    def _say(self, data):
        self._pub.publish(String(data=json.dumps(data, default=str)))

    def _on_watch(self, msg):
        try:
            topic = json.loads(msg.data)["topic"]
        except (ValueError, KeyError, TypeError):
            return
        if not isinstance(topic, str):
            return
        now = time.monotonic()
        if topic in self._watched:
            self._watched[topic]["seen_at"] = now
            return
        types = dict(self._node.get_topic_names_and_types()).get(topic)
        if not types:
            self._say({"topic": topic, "error": "No such topic"})
            return
        if len(self._watched) >= MAX_WATCHED:
            self._say({"topic": topic, "error": f"Already watching {MAX_WATCHED} topics, close one"})
            return
        try:
            cls = get_message(types[0])
        except (AttributeError, ModuleNotFoundError, ValueError) as e:
            self._say({"topic": topic, "type": types[0], "error": f"Can't load {types[0]}: {e}"})
            return
        pubs = self._node.get_publishers_info_by_topic(topic)
        latched = bool(pubs) and all(p.qos_profile.durability == DurabilityPolicy.TRANSIENT_LOCAL for p in pubs)
        qos = QoSProfile(depth=10,
                         reliability=ReliabilityPolicy.RELIABLE if latched else ReliabilityPolicy.BEST_EFFORT,
                         durability=DurabilityPolicy.TRANSIENT_LOCAL if latched else DurabilityPolicy.VOLATILE)
        watch = {"type": types[0], "cls": cls, "stamps": deque(maxlen=MAX_STAMPS), "sizes": deque(maxlen=MAX_STAMPS),
                 "raw": None, "last_at": None, "count": 0, "seen_at": now}
        watch["sub"] = self._node.create_subscription(cls, topic, lambda raw, w=watch: self._on_message(w, raw),
                                                      qos, raw=True)
        self._watched[topic] = watch

    def _on_message(self, watch, raw):
        now = time.monotonic()
        watch["stamps"].append(now)
        watch["sizes"].append(len(raw))
        watch["raw"] = raw
        watch["last_at"] = now
        watch["count"] += 1

    def _tick(self):
        now = time.monotonic()
        for topic, w in list(self._watched.items()):
            if now - w["seen_at"] > IDLE_S:
                self._node.destroy_subscription(w["sub"])
                del self._watched[topic]
                continue
            while w["stamps"] and now - w["stamps"][0] > WINDOW_S:
                w["stamps"].popleft()
                w["sizes"].popleft()
            hz, bandwidth = rate(w["stamps"], w["sizes"], now)
            message, error = None, None
            if w["raw"] is not None:
                try:
                    message = _finite(message_to_ordereddict(deserialize_message(w["raw"], w["cls"]),
                                                             truncate_length=TRUNCATE))
                    if len(json.dumps(message, default=str)) > MAX_MESSAGE_CHARS:
                        message, error = None, "Message too large to show"
                except Exception as e:
                    error = f"Can't read the message: {e}"
            self._say({"topic": topic, "type": w["type"], "hz": hz, "bandwidth_bps": bandwidth, "count": w["count"],
                       "publishers": self._node.count_publishers(topic),
                       "subscribers": max(0, self._node.count_subscribers(topic) - 1),
                       "message": message, "message_error": error,
                       "message_age_s": None if w["last_at"] is None else now - w["last_at"], "window_s": WINDOW_S})

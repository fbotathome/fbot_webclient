import json
import socket
import subprocess

import rclpy
from rclpy.node import Node
from std_msgs.msg import String
from std_srvs.srv import Trigger

from localIp import local_ip
from sensorHealth import SensorHealth
from systemUsage import SystemUsage
from topicProbe import TopicProbe


class RobotStatusPublisher(Node):
    def __init__(self):
        super().__init__("robot_status_publisher")
        self._pub = self.create_publisher(String, "/fbot_webclient/robot_status", 10)
        self._usage = SystemUsage()
        self.create_service(Trigger, "/fbot_webclient/processes", self._on_processes)
        self._probe = TopicProbe(self)
        self._health = SensorHealth(self)
        self.create_timer(1.0, self._publish)

    def _on_processes(self, _request, response):
        response.success = True
        response.message = json.dumps(self._usage.processes())
        return response

    def _publish(self):
        nodes = self._get_nodes()
        topics = self._get_topics()
        msg = String()
        msg.data = json.dumps(
            {
                "hostname": socket.gethostname(),
                **self._usage.summary(),
                "wifi": self._get_wifi(),
                "nodes": nodes,
                "nodes_count": len(nodes),
                "topics": topics,
                "topics_count": len(topics),
                "health": self._health.report(set(nodes)),
            }
        )
        try:
            self._pub.publish(msg)
        except Exception as e:
            self.get_logger().error(f"Failed to publish status: {e}")

    def _get_wifi(self):
        try:
            out = subprocess.check_output(
                ["nmcli", "-t", "-f", "ACTIVE,SSID,SIGNAL", "dev", "wifi", "list", "--rescan", "no"],
                timeout=2,
                text=True,
            )
            for line in out.splitlines():
                parts = line.split(":")
                if len(parts) >= 3 and parts[0] == "yes" and parts[1]:
                    return {"ssid": parts[1], "signal": int(parts[2]), "type": "wifi"}
        except Exception:
            pass

        try:
            out = subprocess.check_output(
                ["nmcli", "-t", "-f", "ACTIVE,NAME,TYPE", "con", "show", "--active"],
                timeout=2,
                text=True,
            )
            for line in out.splitlines():
                parts = line.split(":")
                if len(parts) >= 3 and parts[0] == "yes":
                    name, conn_type = parts[1], parts[2]
                    ip = local_ip()
                    return {"ssid": name, "signal": None, "ip": ip, "type": conn_type}
        except Exception:
            pass

        ip = local_ip()
        return {"ssid": None, "signal": None, "ip": ip, "type": "unknown"}

    def _get_nodes(self):
        return self.get_node_names()

    def _get_topics(self):
        return [name for name, _ in self.get_topic_names_and_types()]


def main():
    rclpy.init()
    node = RobotStatusPublisher()
    rclpy.spin(node)
    node.destroy_node()
    rclpy.shutdown()


if __name__ == "__main__":
    main()

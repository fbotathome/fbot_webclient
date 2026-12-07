"""Power control of one robot computer for the web client's Dashboard. One per machine:

    python3 ros_nodes/powerNode.py --machine jetson

  * /fbot_webclient/power/<machine>/status (std_msgs/String JSON): 1 Hz heartbeat;
  * /fbot_webclient/power/<machine>/request (std_msgs/String JSON):
    {"id", "action": "shutdown"|"reboot", "password"}; the answer goes to
    /fbot_webclient/power/<machine>/response as {"id", "success", "message"}, then the
    machine powers off or reboots after --shutdown-delay seconds.

The password is checked here against the hash in ~/.config/fbot_webclient/power_password,
written by `python3 ros_nodes/powerNode.py --set-password`. Without it nothing is accepted.
Powering off and rebooting run `sudo -n systemctl poweroff|reboot`, which need a sudoers
rule; scripts/setup_power.sh writes both.
--dry-run does everything except powering off or rebooting.
"""

import argparse
import getpass
import hashlib
import hmac
import json
import os
import secrets
import socket
import subprocess
import time

import psutil
import rclpy
from rclpy.node import Node
from std_msgs.msg import String
from std_srvs.srv import Trigger

from localIp import local_ip
from systemUsage import SystemUsage

COMMANDS = {
    "shutdown": ["sudo", "-n", "/usr/bin/systemctl", "poweroff"],
    "reboot": ["sudo", "-n", "/usr/bin/systemctl", "reboot"],
}
VERBS = {"shutdown": "shutting down", "reboot": "rebooting"}
PASSWORD_FILE = os.path.expanduser("~/.config/fbot_webclient/power_password")
PBKDF2_ROUNDS = 200_000
WRONG_PASSWORD_LOCK_S = 2.0


def _allowed(command):
    try:
        return subprocess.run(["sudo", "-n", "-l", *command[2:]], capture_output=True, timeout=5).returncode == 0
    except Exception:
        return False


def hash_password(password, salt=None, rounds=PBKDF2_ROUNDS):
    salt = salt or secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), rounds).hex()
    return f"pbkdf2_sha256${rounds}${salt}${digest}"


def check_password(password, stored):
    try:
        scheme, rounds, salt, _ = stored.strip().split("$")
        if scheme != "pbkdf2_sha256" or not isinstance(password, str):
            return False
        return hmac.compare_digest(hash_password(password, salt, int(rounds)), stored.strip())
    except ValueError:
        return False


def read_password_hash(path=PASSWORD_FILE):
    try:
        with open(path) as f:
            return f.read().strip() or None
    except OSError:
        return None


def set_password(path=PASSWORD_FILE):
    password = getpass.getpass("New power password: ")
    if not password or password != getpass.getpass("Repeat it: "):
        raise SystemExit("Passwords empty or different; nothing changed.")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(hash_password(password) + "\n")
    print(f"Saved in {path}. Restart powerNode.py to use it.")



class PowerNode(Node):
    def __init__(self, machine, shutdown_delay, dry_run):
        super().__init__(f"power_{machine}")
        self._machine = machine
        self._delay = shutdown_delay
        self._dry_run = dry_run
        self._can = {action: dry_run or _allowed(cmd) for action, cmd in COMMANDS.items()}
        self._password_hash = read_password_hash()
        self._locked_until = 0.0
        self._shutting_down = False

        prefix = f"/fbot_webclient/power/{machine}"
        self._status_pub = self.create_publisher(String, f"{prefix}/status", 10)
        self._response_pub = self.create_publisher(String, f"{prefix}/response", 10)
        self.create_subscription(String, f"{prefix}/request", self._on_request, 10)
        self._usage = SystemUsage()
        self.create_service(Trigger, f"{prefix}/processes", self._on_processes)
        self.create_timer(1.0, self._publish_status)
        self._publish_status()
        self.get_logger().info(
            f"Power node for '{machine}' ready ("
            + ("DRY RUN" if dry_run else ", ".join(f"{a} {'allowed' if ok else 'NOT permitted'}" for a, ok in self._can.items()))
            + ("" if self._password_hash else "; no password set: run powerNode.py --set-password") + ")"
        )

    def _publish_status(self):
        if self._shutting_down:
            return  # a powered-off machine sends nothing
        self._status_pub.publish(String(data=json.dumps({
            "machine": self._machine,
            "hostname": socket.gethostname(),
            "ip": local_ip(),
            "uptime_s": int(time.time() - psutil.boot_time()),
            "can_shutdown": self._can["shutdown"],
            "can_reboot": self._can["reboot"],
            "password_set": bool(self._password_hash),
            "dry_run": self._dry_run,
            "usage": self._usage.summary(),
        })))

    def _on_processes(self, _request, response):
        response.success = True
        response.message = json.dumps(self._usage.processes())
        return response

    def _on_request(self, msg):
        try:
            req = json.loads(msg.data)
        except json.JSONDecodeError:
            return
        if not isinstance(req, dict):
            return
        success, message = self.decide(req.get("action"), req.get("password"))
        self._response_pub.publish(String(data=json.dumps({"id": req.get("id"), "success": success, "message": message})))

    def decide(self, action, password):
        if action not in COMMANDS:
            return False, f"{self._machine}: unknown action"
        if self._shutting_down:
            return True, f"{self._machine} is already {self._shutting_down}"
        if not self._password_hash:
            return False, f"{self._machine}: no power password set (run powerNode.py --set-password)"
        if time.monotonic() < self._locked_until:
            return False, f"{self._machine}: wrong password, wait a moment"
        if not check_password(password, self._password_hash):
            self._locked_until = time.monotonic() + WRONG_PASSWORD_LOCK_S
            self.get_logger().warn(f"Wrong power password for {action}")
            return False, f"{self._machine}: wrong password"
        if not self._can[action]:
            return False, f"{self._machine}: no permission to {action} (run scripts/setup_power.sh)"

        self._shutting_down = VERBS[action]
        self.get_logger().warn(
            f"{action} requested from the web client: in {self._delay:.0f} s" + (" (DRY RUN)" if self._dry_run else "")
        )
        self._timer = self.create_timer(self._delay, lambda: self._run(action))
        return True, f"{self._machine} {VERBS[action]} in {self._delay:.0f} s" + (" (dry run)" if self._dry_run else "")

    def _run(self, action):
        self._timer.cancel()
        if self._dry_run:
            self.get_logger().warn(f"DRY RUN: would {action} now")
            self._shutting_down = False
            return
        result = subprocess.run(COMMANDS[action], capture_output=True, text=True)
        if result.returncode != 0:
            self.get_logger().error(f"{action} failed: {result.stderr.strip()}")
            self._shutting_down = False


def main():
    parser = argparse.ArgumentParser(description="Web client power control for one machine")
    parser.add_argument("--set-password", action="store_true", help="save the password the page must send, then exit")
    parser.add_argument("--machine", help="machine id, as in config/power_machines.json (e.g. jetson, nuc)")
    parser.add_argument("--shutdown-delay", type=float, default=2.0, help="seconds between the reply and powering off")
    parser.add_argument("--dry-run", action="store_true", help="do everything except powering off")
    args, ros_args = parser.parse_known_args()
    if args.set_password:
        set_password()
        return
    if not args.machine:
        parser.error("--machine is required")

    rclpy.init(args=ros_args)
    node = PowerNode(args.machine, args.shutdown_delay, args.dry_run)
    try:
        rclpy.spin(node)
    except KeyboardInterrupt:
        pass
    finally:
        node.destroy_node()
        rclpy.try_shutdown()


if __name__ == "__main__":
    main()

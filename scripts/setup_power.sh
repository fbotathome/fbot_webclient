#!/bin/bash
set -e
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
RULE="$(id -un) ALL=(root) NOPASSWD: /usr/bin/systemctl poweroff, /usr/bin/systemctl reboot"
TMP=$(mktemp)
echo "$RULE" > "$TMP"
sudo visudo -cf "$TMP"
sudo install -m 0440 -o root -g root "$TMP" /etc/sudoers.d/fbot-power
rm -f "$TMP"
echo "Sudoers rule saved: $RULE"
[ -f /opt/ros/humble/setup.bash ] && source /opt/ros/humble/setup.bash
python3 "$SCRIPT_DIR/../ros_nodes/powerNode.py" --set-password

import socket
import subprocess

VIRTUAL_PREFIXES = ("lo", "docker", "br-", "veth", "virbr", "vboxnet", "lxcbr", "podman", "cni", "flannel")


def local_ip():
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.connect(("192.0.2.1", 9))
            return sock.getsockname()[0]
    except OSError:
        pass
    try:
        out = subprocess.run(
            ["ip", "-4", "-o", "addr", "show", "scope", "global"], capture_output=True, text=True, timeout=2
        ).stdout
    except (OSError, subprocess.SubprocessError):
        return None
    found = []
    for line in out.splitlines():
        fields = line.split()
        if len(fields) > 3 and not fields[1].startswith(VIRTUAL_PREFIXES):
            found.append((fields[1], fields[3].split("/")[0]))
    found.sort(key=lambda iface: not iface[0].startswith("wl"))
    return found[0][1] if found else None


if __name__ == "__main__":
    print(local_ip() or "")

import glob
import os
import shutil
import subprocess
import time

import psutil

JETSON_LOAD_FILES = [
    "/sys/devices/gpu.0/load",
    "/sys/devices/platform/gpu.0/load",
    "/sys/devices/17000000.ga10b/load",
    "/sys/devices/platform/17000000.ga10b/load",
    "/sys/devices/platform/17000000.gpu/load",
    "/sys/devices/platform/bus@0/17000000.gpu/load",
]
THERMAL_ROOT = "/sys/class/thermal"
CPU_SENSORS = (("coretemp", "Package id 0"), ("k10temp", "Tctl"), ("zenpower", "Tctl"))
SMI_TIMEOUT_S = 2
CPU_SAMPLE_S = 0.5
COMMAND_CHARS = 160
PYTHONS = {"python", "python3", "python3.10", "python3.11", "python3.12"}


def _smi(*query):
    out = subprocess.run(["nvidia-smi", *query, "--format=csv,noheader,nounits"], capture_output=True,
                         text=True, timeout=SMI_TIMEOUT_S)
    if out.returncode != 0:
        raise OSError(out.stderr.strip())
    return [[f.strip() for f in line.split(",")] for line in out.stdout.splitlines() if line.strip()]


def _jetson_load_file():
    for path in JETSON_LOAD_FILES + sorted(glob.glob("/sys/devices/platform/*gpu*/load")) \
            + sorted(glob.glob("/sys/devices/platform/bus@0/*gpu*/load")):
        if os.access(path, os.R_OK):
            return path
    return None


def thermal_zones(root=THERMAL_ROOT):
    zones = {}
    for zone in sorted(glob.glob(os.path.join(root, "thermal_zone*"))):
        try:
            with open(os.path.join(zone, "type")) as f:
                name = f.read().strip()
            with open(os.path.join(zone, "temp")) as f:
                temp = int(f.read().strip()) / 1000.0
        except (OSError, ValueError):
            continue
        if -40 < temp < 150:
            zones[name] = max(temp, zones.get(name, temp))
    return zones


def zone_max(zones, word):
    temps = [t for name, t in zones.items() if word in name.lower()]
    return max(temps) if temps else None


def _psutil_cpu_temp():
    try:
        sensors = psutil.sensors_temperatures()
    except (AttributeError, OSError):
        return None
    for chip, label in CPU_SENSORS:
        for entry in sensors.get(chip, []):
            if entry.label == label:
                return entry.current
        if sensors.get(chip):
            return max(e.current for e in sensors[chip])
    return None


class SystemUsage:
    def __init__(self):
        psutil.cpu_percent(interval=None)
        self._nvidia = shutil.which("nvidia-smi") is not None
        self._jetson_load = _jetson_load_file()

    def cpu(self):
        return psutil.cpu_percent(interval=None)

    def memory(self):
        mem = psutil.virtual_memory()
        gib = 1024 ** 3
        return {"total_gb": round(mem.total / gib, 1), "available_gb": round(mem.available / gib, 1),
                "used_gb": round(mem.used / gib, 1), "percent": mem.percent}

    def gpu(self):
        if self._nvidia:
            try:
                util, used, total, name = _smi("--query-gpu=utilization.gpu,memory.used,memory.total,name")[0][:4]
                return {"name": name, "percent": float(util), "memory_used_mb": float(used),
                        "memory_total_mb": float(total)}
            except (OSError, ValueError, IndexError, subprocess.TimeoutExpired):
                pass
        if self._jetson_load:
            try:
                with open(self._jetson_load) as f:
                    load = int(f.read().strip())
            except (OSError, ValueError):
                return None
            return {"name": "Jetson GPU (shared memory)", "percent": load / 10.0, "memory_used_mb": None,
                    "memory_total_mb": None}
        return None

    def temperatures(self):
        zones = thermal_zones()
        cpu = _psutil_cpu_temp()
        if cpu is None:
            cpu = zone_max(zones, "cpu")
        if cpu is None and zones:
            cpu = max(zones.values())
        gpu = None
        if self._nvidia:
            try:
                gpu = float(_smi("--query-gpu=temperature.gpu")[0][0])
            except (OSError, ValueError, IndexError, subprocess.TimeoutExpired):
                gpu = None
        if gpu is None:
            gpu = zone_max(zones, "gpu")
        return {"cpu": None if cpu is None else round(cpu, 1), "gpu": None if gpu is None else round(gpu, 1)}

    def summary(self):
        return {"cpu": self.cpu(), "memory": self.memory(), "gpu": self.gpu(), "temperatures": self.temperatures()}

    def _gpu_by_pid(self):
        if not self._nvidia:
            return {}
        try:
            out = subprocess.run(["nvidia-smi", "pmon", "-c", "1", "-s", "um"], capture_output=True, text=True,
                                 timeout=SMI_TIMEOUT_S)
        except (OSError, subprocess.TimeoutExpired):
            return {}
        return parse_pmon(out.stdout) if out.returncode == 0 else {}

    def processes(self):
        procs = []
        for p in psutil.process_iter(["pid", "name", "cmdline", "username"]):
            try:
                p.cpu_percent(None)
                procs.append(p)
            except (psutil.NoSuchProcess, psutil.AccessDenied):
                continue
        time.sleep(CPU_SAMPLE_S)
        cores = psutil.cpu_count() or 1
        gpu = self._gpu_by_pid()
        rows = []
        for p in procs:
            try:
                with p.oneshot():
                    cpu = p.cpu_percent(None) / cores
                    rss = p.memory_info().rss
            except (psutil.NoSuchProcess, psutil.AccessDenied):
                continue
            if rss == 0:
                continue
            cmdline = p.info["cmdline"] or []
            rows.append({"pid": p.pid, "name": display_name(p.info["name"] or "?", cmdline),
                         "user": p.info["username"], "cpu": round(cpu, 1), "memory_mb": round(rss / 2 ** 20, 1),
                         "gpu": gpu.get(p.pid, {}).get("gpu"), "gpu_memory_mb": gpu.get(p.pid, {}).get("memory"),
                         "command": " ".join(cmdline)[:COMMAND_CHARS]})
        rows.sort(key=lambda r: r["cpu"], reverse=True)
        return {"processes": rows, "cores": cores, "gpu_per_process": self._nvidia}


def parse_pmon(text):
    lines = text.splitlines()
    if not lines or not lines[0].startswith("#"):
        return {}
    header = lines[0].lstrip("#").split()
    if "pid" not in header:
        return {}
    cols = {"gpu": header.index("sm") if "sm" in header else None,
            "memory": header.index("fb") if "fb" in header else None}
    pid_col = header.index("pid")
    result = {}
    for line in lines[1:]:
        if line.startswith("#"):
            continue
        fields = line.split()
        try:
            pid = int(fields[pid_col])
        except (ValueError, IndexError):
            continue
        entry = result.setdefault(pid, {"gpu": 0.0, "memory": None})
        for key, col in cols.items():
            try:
                value = float(fields[col])
            except (TypeError, ValueError, IndexError):
                continue
            entry[key] = (entry[key] or 0.0) + value
    return result


def display_name(name, cmdline):
    for arg in cmdline:
        if arg.startswith("__node:="):
            return arg.split(":=", 1)[1]
    if name in PYTHONS or os.path.basename(cmdline[0] if cmdline else "") in PYTHONS:
        args = cmdline[1:]
        while args and args[0].startswith("-"):
            flag = args.pop(0)
            if flag == "-m" and args:
                return args[0]
        if args:
            return os.path.basename(args[0])
    return name

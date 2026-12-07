import { startStatusMonitor, getStatusAge } from "../controllers/robotStatusController.js";
import { loadMachines, startPowerMonitor, powerMachine, powerAll } from "../controllers/powerController.js";
import { startLogs } from "../controllers/logsController.js";
import { initLogsView, renderLogs, destroyLogsView } from "../views/logsView.js";
import { onConnectionChange, callProcesses, subscribeTopicProbe, publishTopicWatch } from "../ros/connection.js";
import { initProcessesView, showProcesses, setProcesses } from "../views/processesView.js";
import { initTopicView, showTopic, setTopicProbe, currentTopic, closeTopic } from "../views/topicView.js";
import CONFIG from "../config.js";
import { el } from "../util.js";

// robotStatusPublisher.py publishes once a second.
const STALE_AFTER_MS = 3500;
const FRESHNESS_PERIOD_MS = 1000;
const HIGH_USAGE_PERCENT = 85; // CPU/memory: red from here up
const WEAK_SIGNAL_PERCENT = 30; // Wi-Fi: red from here down (high signal is good)
const PROCESSES_PERIOD_MS = 2000;
const TOPIC_WATCH_PERIOD_MS = 2000;

let _stopMonitor = null;
let _stopConnection = null;
let _stopPower = null;
let _stopLogs = null;
let _freshnessTimer = null;
let _abortController = null;
let _session = 0;

let _connected = false;
let _status = null; // last robot status message
let _openList = null; // "nodes" | "topics" | null
let _openProcs = null;
let _procsTimer = null;
let _procsToken = 0;
let _topicTimer = null;
let _stopProbe = null;
let _machines = [];
let _powerStates = {};
const _busy = new Set();

const _els = {};

function _cacheElements() {
  for (const id of [
    "wifi-val", "wifi-bar", "wifi-sub",
    "nodes-val", "topics-val", "nodes-card", "topics-card", "dash-cards", "dash-connection",
    "dash-connection-text", "dash-list", "dash-list-title", "dash-list-filter", "dash-list-items",
    "dash-list-close", "dash-power-grid", "cpu-card", "memory-card", "gpu-card",
    "dash-health", "dash-health-base", "dash-health-sensors", "dash-local-title", "dash-group-ros",
    "dash-procs", "dash-procs-close", "dash-topic", "dash-topic-back", "dash-topic-close",
  ]) {
    _els[id] = document.getElementById(id);
  }
}

function _setBar(el, percent, isBad) {
  if (!el) return;
  const p = Math.max(0, Math.min(100, Number(percent) || 0));
  el.style.width = `${p}%`;
  el.classList.toggle("dash-bar-fill--high", isBad(p));
}

const _highUsage = (p) => p >= HIGH_USAGE_PERCENT;
const _weakSignal = (p) => p <= WEAK_SIGNAL_PERCENT;

function _formatWifi(wifi) {
  if (!wifi) return { main: "N/A", sub: "", signal: 0 };
  if (!wifi.ssid) return { main: wifi.type || "Disconnected", sub: wifi.ip ?? "", signal: 0 };
  const parts = [];
  if (wifi.signal != null) parts.push(`Signal ${wifi.signal}%`);
  if (wifi.ip) parts.push(wifi.ip);
  return { main: wifi.ssid, sub: parts.join(" · "), signal: wifi.signal ?? 0 };
}

const USAGE_KINDS = ["cpu", "memory", "gpu"];
const USAGE_LABELS = { cpu: "CPU", memory: "Memory", gpu: "GPU" };
const USAGE_ICONS = { cpu: "cpu.svg", memory: "hard-drive.svg", gpu: "gpu.svg" };

const TEMP_WARN_C = 80;
const TEMP_HOT_C = 90;
const SENSOR_STATE_TEXT = { silent: "silent", off: "not running" };

function _usage(kind, data) {
  if (kind === "cpu") return { percent: data.cpu, sub: "Show processes", temp: data.temperatures?.cpu };
  if (kind === "memory") {
    const mem = data.memory;
    return { percent: mem.percent, sub: `${mem.used_gb} / ${mem.total_gb} GB`, title: `${mem.available_gb} GB free` };
  }
  const gpu = data.gpu;
  if (!gpu) return { percent: null, sub: "No NVIDIA or Jetson GPU found" };
  const sub = gpu.memory_total_mb
    ? `${(gpu.memory_used_mb / 1024).toFixed(1)} / ${(gpu.memory_total_mb / 1024).toFixed(1)} GB`
    : "Shares system memory";
  return { percent: gpu.percent, sub, title: `${gpu.name} · ${sub}`, temp: data.temperatures?.gpu };
}

function _setTemp(card, temp) {
  let el = card.querySelector(".card-temp");
  if (temp == null) {
    el?.remove();
    return;
  }
  if (!el) {
    el = document.createElement("span");
    el.className = "card-temp";
    card.querySelector(".card-title").append(el);
  }
  el.textContent = `${Math.round(temp)}°C`;
  el.classList.toggle("card-temp--warn", temp >= TEMP_WARN_C && temp < TEMP_HOT_C);
  el.classList.toggle("card-temp--hot", temp >= TEMP_HOT_C);
}

function _chip(className, label, value) {
  const chip = document.createElement("span");
  chip.className = `dash-chip ${className}`;
  chip.append(el("span", "dash-chip-label", label), el("span", "dash-chip-value", value));
  return chip;
}

function _renderHealth(health) {
  _els["dash-health"].hidden = !health;
  if (!health) return;
  const base = health.base ?? {};
  const chips = [];
  if (base.emergency_button != null) {
    chips.push(_chip(base.emergency_button ? "dash-chip--ok" : "dash-chip--bad", "E-stop",
      base.emergency_button ? "Released" : "PRESSED"));
  }
  if (base.connected != null) {
    chips.push(_chip(base.connected ? "dash-chip--ok" : "dash-chip--bad", "Base",
      base.connected ? "Connected" : "Disconnected"));
  }
  if (base.battery_voltage != null) chips.push(_chip("", "Battery", `${base.battery_voltage.toFixed(1)} V`));
  if (base.temperature != null) {
    const hot = base.temperature >= TEMP_HOT_C ? "dash-chip--bad" : base.temperature >= TEMP_WARN_C ? "dash-chip--warn" : "";
    chips.push(_chip(hot, "Base temp", `${Math.round(base.temperature)}°C`));
  }
  _els["dash-health-base"].replaceChildren(...chips);
  _els["dash-health-base"].hidden = !chips.length;
  const list = _els["dash-health-sensors"];
  const key = health.sensors.map((s) => `${s.name}\u0000${s.topic ?? ""}`).join("\u0001");
  if (list.dataset.key !== key) {
    list.dataset.key = key;
    list.replaceChildren(...health.sensors.map((s) => {
      const item = document.createElement(s.topic ? "button" : "span");
      item.className = "dash-sensor";
      item.append(el("span", "dash-sensor-dot"), el("span", "dash-sensor-name", s.name), el("span", "dash-sensor-hz"));
      if (s.topic) {
        item.type = "button";
        item.title = s.topic;
        item.addEventListener("click", () => {
          _closeProcs();
          _openTopic(s.topic);
        }, { signal: _abortController.signal });
      }
      return item;
    }));
  }
  health.sensors.forEach((s, i) => {
    const item = list.children[i];
    item.dataset.state = s.state;
    item.lastChild.textContent = s.state === "ok" ? (s.hz != null ? `${s.hz} Hz` : "running") : SENSOR_STATE_TEXT[s.state];
  });
}

function _fillUsageCard(card, kind, data) {
  const { percent, sub, title, temp } = _usage(kind, data);
  _setTemp(card, temp);
  card.querySelector(".card-value").textContent = percent == null ? "None" : `${Number(percent).toFixed(0)}%`;
  _setBar(card.querySelector(".dash-bar-fill"), percent ?? 0, _highUsage);
  const subEl = card.querySelector(".dash-card-sub");
  subEl.textContent = sub;
  subEl.title = title ?? sub;
}

function _updateCards(data) {
  _status = data;
  for (const kind of USAGE_KINDS) _fillUsageCard(_els[`${kind}-card`], kind, data);
  _renderHealth(data.health);

  const wifi = _formatWifi(data.wifi);
  _els["wifi-val"].textContent = wifi.main;
  _els["wifi-val"].title = wifi.main;
  _setBar(_els["wifi-bar"], wifi.signal, _weakSignal);
  _els["wifi-sub"].textContent = wifi.sub;
  _renderMachineCards();

  _els["nodes-val"].textContent = data.nodes_count;
  _els["topics-val"].textContent = data.topics_count;
  if (_openList) _renderList();
  _renderFreshness();
}

function _renderFreshness() {
  const bar = _els["dash-connection"];
  const text = _els["dash-connection-text"];
  if (!bar || !text) return;
  const age = getStatusAge();
  let state;
  let message;
  if (!_connected) {
    state = "down";
    message = `Disconnected from rosbridge (${CONFIG.rosbridgeUrl}) — retrying…`;
  } else if (age === null) {
    state = "stale";
    message = "Connected — waiting for robot status (is robotStatusPublisher.py running?)";
  } else if (age > STALE_AFTER_MS) {
    state = "stale";
    message = `No robot status for ${Math.round(age / 1000)} s — values below are out of date`;
  } else {
    state = "ok";
    message = "Connected — live";
  }
  bar.classList.remove("dash-connection--ok", "dash-connection--stale", "dash-connection--down");
  bar.classList.add(`dash-connection--${state}`);
  text.textContent = message;
  _els["dash-cards"]?.classList.toggle("dash-cards--stale", state !== "ok" && _status !== null);
  _els["dash-health"]?.classList.toggle("dash-health--stale", state !== "ok" && _status !== null);
}

function _renderList() {
  const items = (_status?.[_openList] ?? []).slice().sort();
  const filter = _els["dash-list-filter"].value.trim().toLowerCase();
  const shown = filter ? items.filter((name) => name.toLowerCase().includes(filter)) : items;
  _els["dash-list-title"].textContent =
    `${_openList === "nodes" ? "Nodes" : "Topics"} (${shown.length}${filter ? ` of ${items.length}` : ""})`;
  const list = _els["dash-list-items"];
  if (!shown.length) {
    const li = document.createElement("li");
    li.className = "dash-list-empty";
    li.textContent = _status ? "Nothing matches." : "No robot status yet.";
    list.replaceChildren(li);
    return;
  }
  list.replaceChildren(
    ...shown.map((name) => {
      const li = document.createElement("li");
      if (_openList === "topics") {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "dash-topic-link";
        button.textContent = name;
        button.title = "Rate, bandwidth and messages (echo)";
        button.addEventListener("click", () => _openTopic(name));
        li.append(button);
      } else {
        li.textContent = name;
      }
      return li;
    }),
  );
}

function _closeProcs() {
  _openProcs?.card.setAttribute("aria-expanded", "false");
  _openProcs = null;
  _procsToken++;
  clearInterval(_procsTimer);
  _procsTimer = null;
  _els["dash-procs"].hidden = true;
}

function _closeTopic() {
  closeTopic();
  clearInterval(_topicTimer);
  _topicTimer = null;
  _els["dash-topic"].hidden = true;
}

function _closeList() {
  _openList = null;
  _els["dash-list"].hidden = true;
  _els["nodes-card"].setAttribute("aria-expanded", "false");
  _els["topics-card"].setAttribute("aria-expanded", "false");
}

function _pollProcesses() {
  const token = _procsToken;
  callProcesses(_openProcs.machine)
    .then((data) => token === _procsToken && setProcesses(data))
    .catch((err) => token === _procsToken && setProcesses(null, `No process list: ${err?.message || err}`));
}

function _toggleProcesses(card, machine, title, sortKey) {
  const same = _openProcs?.card === card;
  _closeProcs();
  if (same) return;
  _closeList();
  _closeTopic();
  _openProcs = { machine, card };
  card.setAttribute("aria-expanded", "true");
  showProcesses(title, sortKey);
  _els["dash-procs"].hidden = false;
  _pollProcesses();
  _procsTimer = setInterval(() => {
    if (_procsToken && _openProcs) _pollProcesses();
  }, PROCESSES_PERIOD_MS);
}

function _openTopic(name) {
  _closeList();
  _els["topics-card"].setAttribute("aria-expanded", "true");
  showTopic(name);
  _els["dash-topic"].hidden = false;
  publishTopicWatch(name);
  clearInterval(_topicTimer);
  _topicTimer = setInterval(() => publishTopicWatch(name), TOPIC_WATCH_PERIOD_MS);
}

function _machineCard(m, kind) {
  const card = document.createElement("button");
  card.className = "card dash-card-button";
  card.dataset.usage = m.id;
  card.dataset.kind = kind;
  card.setAttribute("aria-expanded", "false");
  card.innerHTML = `
    <h3 class="card-title"><img src="assets/cards/${USAGE_ICONS[kind]}" class="card-icon" alt="" /><span></span></h3>
    <p class="card-value">--</p>
    <div class="dash-bar"><div class="dash-bar-fill"></div></div>
    <p class="dash-card-sub"></p>`;
  card.querySelector(".card-title span").textContent = USAGE_LABELS[kind];
  const sortKey = kind === "memory" ? "memory_mb" : kind;
  card.addEventListener("click", () => _toggleProcesses(card, m.id, `Processes · ${m.name}`, sortKey), {
    signal: _abortController.signal,
  });
  return card;
}

function _machineGroup(m) {
  const group = document.createElement("div");
  group.className = "dash-group";
  group.dataset.machine = m.id;
  const metrics = el("div", "dash-group-metrics");
  metrics.append(...USAGE_KINDS.map((kind) => _machineCard(m, kind)));
  group.append(el("h3", "dash-group-title", m.name), metrics);
  return group;
}

function _renderMachineCards() {
  const local = _machines.filter((m) => {
    const hostname = _powerStates[m.id]?.status?.hostname;
    return !!hostname && hostname === _status?.hostname;
  });
  _els["dash-local-title"].textContent = local.length ? local.map((m) => m.name).join(" + ") : "This computer";
  for (const m of _machines) {
    const group = _els["dash-cards"].querySelector(`[data-machine="${m.id}"]`);
    if (!group) continue;
    const state = _powerStates[m.id];
    const s = state?.status;
    const usage = state?.online ? s?.usage : null;
    group.hidden = !!s?.hostname && s.hostname === _status?.hostname;
    [...group.querySelectorAll("[data-usage]")].forEach((card, i) => {
      card.hidden = !usage && i > 0;
      card.classList.toggle("dash-machine-offline", !usage);
      if (usage) {
        card.disabled = false;
        card.querySelector(".card-title span").textContent = USAGE_LABELS[card.dataset.kind];
        _fillUsageCard(card, card.dataset.kind, usage);
        return;
      }
      card.querySelector(".card-title span").textContent = "Status";
      _setTemp(card, null);
      card.querySelector(".card-value").textContent = state?.online ? "Online" : "Offline";
      _setBar(card.querySelector(".dash-bar-fill"), 0, _highUsage);
      card.querySelector(".dash-card-sub").textContent = state?.online
        ? "Update its powerNode.py to see its usage"
        : s ? "No heartbeat from its power node" : "No power node seen";
      card.disabled = !state?.online;
    });
  }
}

function _toggleList(which) {
  _openList = _openList === which ? null : which;
  if (_openList) {
    _closeProcs();
    _closeTopic();
  }
  _els["dash-list"].hidden = !_openList;
  _els["nodes-card"].setAttribute("aria-expanded", String(_openList === "nodes"));
  _els["topics-card"].setAttribute("aria-expanded", String(_openList === "topics"));
  if (_openList) {
    _els["dash-list-filter"].value = "";
    _renderList();
  }
}

function _formatUptime(seconds) {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

const ACTIONS = {
  reboot: { label: "Restart", verb: "restart", can: "can_reboot" },
  shutdown: { label: "Shutdown", verb: "power off", can: "can_shutdown" },
};

function _closeConfirm(card) {
  const form = card.querySelector(".dash-power-confirm");
  form.hidden = true;
  form.querySelector("input").value = "";
  card.querySelector(".dash-power-actions").hidden = false;
  _renderPower();
}

function _withPassword(card, targetName, run) {
  const form = card.querySelector(".dash-power-confirm");
  const input = form.querySelector("input");
  const signal = _abortController.signal;
  for (const button of card.querySelectorAll(".dash-power-actions button")) {
    button.addEventListener("click", () => {
      const { verb } = ACTIONS[button.dataset.action];
      form.dataset.action = button.dataset.action;
      input.placeholder = `Password to ${verb} ${targetName()}`;
      input.setAttribute("aria-label", input.placeholder);
      form.querySelector('button[type="submit"]').textContent = `${ACTIONS[button.dataset.action].label}`;
      card.querySelector(".dash-power-actions").hidden = true;
      form.hidden = false;
      input.focus();
    }, { signal });
  }
  form.querySelector('button[type="button"]').addEventListener("click", () => _closeConfirm(card), { signal });
  form.addEventListener("keydown", (event) => {
    if (event.key === "Escape") _closeConfirm(card);
  }, { signal });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const password = input.value;
    if (!password) return;
    const action = form.dataset.action;
    _closeConfirm(card);
    card.querySelectorAll(".dash-power-actions button").forEach((b) => (b.disabled = true));
    _busy.add(card);
    await run(action, password);
    _busy.delete(card);
    _renderPower();
  }, { signal });
}

function _setMessage(card, text, kind) {
  const msg = card.querySelector(".dash-power-msg");
  msg.textContent = text;
  msg.classList.toggle("dash-power-msg--ok", kind === "ok");
  msg.classList.toggle("dash-power-msg--error", kind === "error");
}

function _powerCard(id, name) {
  const card = document.createElement("div");
  card.className = "dash-power-card";
  card.dataset.machine = id;
  card.innerHTML = `
    <div class="dash-power-head"><h3></h3><span class="dash-power-badge">…</span></div>
    <p class="dash-power-detail"></p>
    <div class="dash-power-actions">
      <button class="dash-shutdown-btn dash-shutdown-btn--soft" data-action="reboot"></button>
      <button class="dash-shutdown-btn" data-action="shutdown"></button>
    </div>
    <form class="dash-power-confirm" hidden>
      <input type="password" autocomplete="current-password">
      <button type="submit" class="dash-shutdown-btn"></button>
      <button type="button" class="dash-btn">Cancel</button>
    </form>
    <p class="dash-power-msg"></p>`;
  card.querySelector("h3").textContent = name;
  for (const button of card.querySelectorAll(".dash-power-actions button")) {
    button.textContent = ACTIONS[button.dataset.action].label + (id === "all" ? " All" : "");
  }
  return card;
}

function _buildPower() {
  const grid = _els["dash-power-grid"];
  const cards = _machines.map((m) => {
    const card = _powerCard(m.id, m.name);
    _withPassword(card, () => m.name, async (action, password) => {
      _setMessage(card, `Asking ${m.name} to ${ACTIONS[action].verb}…`, null);
      const result = await powerMachine(m.id, action, password);
      _setMessage(card, result.message, result.success ? "ok" : "error");
    });
    return card;
  });

  const all = _powerCard("all", "Full System");
  all.querySelector(".dash-power-badge").remove();
  const online = () => _machines.filter((m) => _powerStates[m.id]?.online);
  _withPassword(all, () => online().map((m) => m.name).join(" + "), async (action, password) => {
    _setMessage(all, `Asking ${online().map((m) => m.name).join(" + ")} to ${ACTIONS[action].verb}…`, null);
    const results = await powerAll(online().map((m) => m.id), action, password);
    const failed = results.filter((r) => !r.success);
    _setMessage(
      all,
      failed.length ? failed.map((r) => r.message).join(" · ") : results.map((r) => r.message).join(" · "),
      failed.length ? "error" : "ok",
    );
  });

  grid.replaceChildren(...cards, all);
  for (const m of _machines) {
    _els["dash-cards"].insertBefore(_machineGroup(m), _els["dash-group-ros"]);
  }
  _renderPower();
  _renderMachineCards();
}

function _renderPower() {
  const grid = _els["dash-power-grid"];
  if (!grid) return;
  for (const m of _machines) {
    const card = grid.querySelector(`[data-machine="${m.id}"]`);
    if (!card) continue;
    const state = _powerStates[m.id] ?? { online: false, status: null };
    const s = state.status;
    const badge = card.querySelector(".dash-power-badge");
    badge.textContent = state.online ? (s?.dry_run ? "Online · dry run" : "Online") : "Offline";
    badge.classList.toggle("dash-power-badge--online", state.online);
    badge.classList.toggle("dash-power-badge--offline", !state.online);

    const detail = card.querySelector(".dash-power-detail");
    if (state.online && s) {
      detail.textContent = [s.hostname, s.ip, `up ${_formatUptime(s.uptime_s)}`].filter(Boolean).join(" · ");
    } else {
      detail.textContent = s ? `Last seen as ${s.hostname}` : "No power node seen (powerNode.py not running?)";
    }

    for (const button of card.querySelectorAll(".dash-power-actions button")) {
      const { verb, can } = ACTIONS[button.dataset.action];
      const why = !state.online
        ? `${m.name} is offline`
        : s?.password_set === undefined
          ? `Update powerNode.py on ${m.name} to ${verb} it from here`
          : !s.password_set
            ? `${m.name} has no power password: run scripts/setup_power.sh on it`
            : !s[can]
              ? `${m.name} has no permission to ${verb}: run scripts/setup_power.sh on it`
              : "";
      if (!_busy.has(card)) button.disabled = !!why;
      button.title = why;
    }
  }
  const allDetail = grid.querySelector('[data-machine="all"] .dash-power-detail');
  if (allDetail) {
    const left = _machines.filter((m) => !_powerStates[m.id]?.online).map((m) => m.name);
    allDetail.textContent = left.length ? `${left.join(", ")} not included: no power node seen` : "";
  }
  const allCard = grid.querySelector('[data-machine="all"]');
  if (allCard && !_busy.has(allCard)) {
    for (const button of allCard.querySelectorAll(".dash-power-actions button")) {
      const { can } = ACTIONS[button.dataset.action];
      button.disabled = !_machines.some((m) => {
        const st = _powerStates[m.id];
        return st?.online && st.status?.password_set && st.status?.[can];
      });
    }
  }
}

export async function initDashboard() {
  const session = ++_session;
  _cacheElements();
  _abortController = new AbortController();
  const signal = _abortController.signal;

  _stopConnection = onConnectionChange((up) => {
    _connected = up;
    _renderFreshness();
  });
  _stopMonitor = startStatusMonitor(_updateCards);
  _freshnessTimer = setInterval(_renderFreshness, FRESHNESS_PERIOD_MS);
  _renderFreshness();

  _els["nodes-card"].addEventListener("click", () => _toggleList("nodes"), { signal });
  _els["topics-card"].addEventListener("click", () => _toggleList("topics"), { signal });
  _els["dash-list-close"].addEventListener("click", () => _toggleList(_openList), { signal });
  _els["dash-list-filter"].addEventListener("input", _renderList, { signal });
  _els["cpu-card"].addEventListener("click", () => _toggleProcesses(_els["cpu-card"], null, "Processes · this computer", "cpu"), { signal });
  _els["memory-card"].addEventListener("click", () => _toggleProcesses(_els["memory-card"], null, "Processes · this computer", "memory_mb"), { signal });
  _els["gpu-card"].addEventListener("click", () => _toggleProcesses(_els["gpu-card"], null, "Processes · this computer", "gpu"), { signal });
  _els["dash-procs-close"].addEventListener("click", _closeProcs, { signal });
  _els["dash-topic-back"].addEventListener("click", () => {
    _closeTopic();
    _toggleList("topics");
  }, { signal });
  _els["dash-topic-close"].addEventListener("click", () => {
    _closeTopic();
    _els["topics-card"].setAttribute("aria-expanded", "false");
  }, { signal });
  initProcessesView({
    title: document.getElementById("dash-procs-title"),
    filter: document.getElementById("dash-procs-filter"),
    state: document.getElementById("dash-procs-state"),
    head: document.getElementById("dash-procs-head"),
    body: document.getElementById("dash-procs-body"),
  }, signal);
  initTopicView({
    name: document.getElementById("dash-topic-name"),
    stats: document.getElementById("dash-topic-stats"),
    error: document.getElementById("dash-topic-error"),
    echo: document.getElementById("dash-topic-echo"),
    pause: document.getElementById("dash-topic-pause"),
  }, signal);
  _stopProbe = subscribeTopicProbe((data) => {
    if (data.topic === currentTopic()) setTopicProbe(data);
  });

  initLogsView(signal);
  _stopLogs = startLogs(renderLogs);

  const machines = await loadMachines();
  if (session !== _session) return; // left the page while loading
  _machines = machines;
  _buildPower();
  _stopPower = startPowerMonitor(_machines, (states) => {
    _powerStates = states;
    _renderPower();
    _renderMachineCards();
  });
  console.log("[dashboard] Status monitoring started.");
}

export function destroyDashboard() {
  _session++;
  [_stopMonitor, _stopConnection, _stopPower, _stopLogs, _stopProbe].forEach((stop) => stop && stop());
  _stopMonitor = _stopConnection = _stopPower = _stopLogs = _stopProbe = null;
  if (_els["dash-procs"]) _closeProcs();
  if (_els["dash-topic"]) _closeTopic();
  _els["dash-cards"]?.querySelectorAll("[data-machine]").forEach((group) => group.remove());
  if (_els["dash-health-sensors"]) {
    _els["dash-health-sensors"].replaceChildren();
    delete _els["dash-health-sensors"].dataset.key;
  }
  destroyLogsView();
  clearInterval(_freshnessTimer);
  _freshnessTimer = null;
  _busy.clear();
  if (_abortController) {
    _abortController.abort();
    _abortController = null;
  }
  if (_els["dash-list"]) _els["dash-list"].hidden = true;
  _openList = null;
  _status = null;
  _machines = [];
  _powerStates = {};
  console.log("[dashboard] Status monitoring stopped.");
}

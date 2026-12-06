import { el } from "../util.js";

let _els = null;
let _paused = false;
let _topic = null;

function _hz(hz) {
  if (hz == null) return "—";
  return hz >= 100 ? hz.toFixed(0) : hz >= 10 ? hz.toFixed(1) : hz.toFixed(2);
}

function _bandwidth(bps) {
  if (bps == null) return "—";
  if (bps >= 1 << 20) return `${(bps / (1 << 20)).toFixed(1)} MB/s`;
  if (bps >= 1024) return `${(bps / 1024).toFixed(1)} KB/s`;
  return `${bps.toFixed(0)} B/s`;
}

function _age(s) {
  if (s == null) return "none received yet";
  return s < 1 ? "just now" : `${s.toFixed(0)} s ago`;
}

export function initTopicView(els, signal) {
  _els = els;
  _els.pause.addEventListener(
    "click",
    () => {
      _paused = !_paused;
      _els.pause.textContent = _paused ? "Resume echo" : "Pause echo";
      _els.pause.setAttribute("aria-pressed", String(_paused));
    },
    { signal },
  );
}

export function showTopic(topic) {
  _topic = topic;
  _paused = false;
  _els.pause.textContent = "Pause echo";
  _els.pause.setAttribute("aria-pressed", "false");
  _els.name.textContent = topic;
  _els.stats.replaceChildren(el("span", "dash-topic-wait", "Measuring on the robot…"));
  _els.echo.textContent = "";
  _els.error.hidden = true;
}

function _stat(label, value) {
  const div = el("div", "dash-topic-stat");
  div.append(el("span", "dash-topic-stat-label", label), el("span", "dash-topic-stat-value", value));
  return div;
}

export function setTopicProbe(data) {
  if (!_els || data.topic !== _topic) return;
  if (data.error && data.hz === undefined) {
    _els.stats.replaceChildren();
    _els.error.textContent = data.error;
    _els.error.hidden = false;
    return;
  }
  _els.stats.replaceChildren(
    _stat("Type", data.type),
    _stat("Rate", data.hz == null ? "—" : `${_hz(data.hz)} Hz`),
    _stat("Bandwidth", _bandwidth(data.bandwidth_bps)),
    _stat("Publishers", String(data.publishers)),
    _stat("Subscribers", String(data.subscribers)),
    _stat("Last message", _age(data.message_age_s)),
  );
  _els.error.hidden = !data.message_error;
  _els.error.textContent = data.message_error || "";
  if (!_paused && data.message) _els.echo.textContent = JSON.stringify(data.message, null, 2);
}

export function currentTopic() {
  return _topic;
}

export function closeTopic() {
  _topic = null;
}

import { el } from "../util.js";

const MAX_ROWS = 300;
const COLUMNS = [
  { key: "name", label: "Name", numeric: false },
  { key: "pid", label: "PID", numeric: true },
  { key: "cpu", label: "CPU", numeric: true },
  { key: "memory_mb", label: "Memory", numeric: true },
  { key: "gpu", label: "GPU", numeric: true, gpu: true },
  { key: "gpu_memory_mb", label: "GPU memory", numeric: true, gpu: true },
  { key: "user", label: "User", numeric: false },
];

let _els = null;
let _data = null;
let _sort = { key: "cpu", desc: true };

function _format(key, value) {
  if (value == null) return "";
  if (key === "cpu" || key === "gpu") return `${value.toFixed(1)}%`;
  if (key === "memory_mb" || key === "gpu_memory_mb") {
    return value >= 1024 ? `${(value / 1024).toFixed(1)} GB` : `${value.toFixed(0)} MB`;
  }
  return String(value);
}

function _columns() {
  return COLUMNS.filter((c) => !c.gpu || _data?.gpu_per_process);
}

function _renderHead() {
  const tr = el("tr");
  for (const c of _columns()) {
    const active = _sort.key === c.key;
    const button = el("button", "dash-procs-sort", c.label + (active ? (_sort.desc ? " ▼" : " ▲") : ""));
    button.type = "button";
    button.addEventListener("click", () => {
      _sort = active ? { key: c.key, desc: !_sort.desc } : { key: c.key, desc: c.numeric };
      render();
    });
    const th = el("th", c.numeric ? "dash-procs-num" : "");
    th.scope = "col";
    th.setAttribute("aria-sort", active ? (_sort.desc ? "descending" : "ascending") : "none");
    th.append(button);
    tr.append(th);
  }
  _els.head.replaceChildren(tr);
}

export function initProcessesView(els, signal) {
  _els = els;
  _els.filter.addEventListener("input", () => render(), { signal });
}

export function showProcesses(title, sortKey) {
  _data = null;
  _sort = { key: sortKey, desc: sortKey !== "name" && sortKey !== "user" };
  _els.title.textContent = title;
  _els.filter.value = "";
  _els.state.textContent = "Loading…";
  render();
}

export function setProcesses(data, error) {
  if (error) {
    _els.state.textContent = error;
    _els.state.classList.add("dash-procs-state--error");
    return;
  }
  _els.state.classList.remove("dash-procs-state--error");
  _data = data;
  if ((_sort.key === "gpu" || _sort.key === "gpu_memory_mb") && !data.gpu_per_process) _sort = { key: "cpu", desc: true };
  render();
}

export function render() {
  _renderHead();
  if (!_data) {
    _els.body.replaceChildren();
    return;
  }
  const filter = _els.filter.value.trim().toLowerCase();
  const rows = filter
    ? _data.processes.filter((p) => `${p.name} ${p.pid} ${p.command} ${p.user}`.toLowerCase().includes(filter))
    : _data.processes.slice();
  const { key, desc } = _sort;
  rows.sort((a, b) => {
    const x = a[key] ?? -Infinity;
    const y = b[key] ?? -Infinity;
    const order = typeof x === "string" || typeof y === "string" ? String(x).localeCompare(String(y)) : x - y;
    return desc ? -order : order;
  });
  const columns = _columns();
  _els.body.replaceChildren(
    ...rows.slice(0, MAX_ROWS).map((p) => {
      const tr = el("tr");
      tr.title = p.command;
      tr.append(...columns.map((c) => el("td", c.numeric ? "dash-procs-num" : "", _format(c.key, p[c.key]))));
      return tr;
    }),
  );
  const total = _data.processes.length;
  _els.state.textContent =
    `${filter ? `${rows.length} of ` : ""}${total} processes` +
    (rows.length > MAX_ROWS ? ` · first ${MAX_ROWS} shown` : "") +
    ` · CPU is a share of all ${_data.cores} cores`;
}

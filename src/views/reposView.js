import { el } from "../util.js";

const MAX_LOG_LINES = 400;

let _els = {};
let _handlers = null;
let _key = "";
let _state = { online: false, repos: null, build: null };
const _choice = new Map();

function _button(text, action, repo, disabled) {
  const button = el("button", "task-btn task-btn--sm", text);
  button.type = "button";
  button.dataset.action = action;
  button.dataset.repo = repo;
  button.disabled = disabled;
  return button;
}

function _row(repo, busy, build, online) {
  const current = repo.branch ?? "";
  const chosen = _choice.get(repo.name) ?? current;
  const select = el("select", "task-input repo-select");
  select.dataset.repo = repo.name;
  select.setAttribute("aria-label", `Branch of ${repo.name}`);
  if (repo.error) select.append(new Option("unreadable", ""));
  else if (!repo.branch) select.append(new Option(`detached at ${repo.commit ?? "?"}`, ""));
  else if (!repo.branches.includes(repo.branch)) select.append(new Option(repo.branch, repo.branch));
  for (const name of repo.branches) select.append(new Option(name, name));
  for (const name of repo.remote_branches) select.append(new Option(`${name} (remote)`, name));
  select.value = chosen;
  select.disabled = !online || !!busy || !!repo.error;

  const changes = repo.changes ? `${repo.changes} modified` : repo.error ? "unreadable" : "";
  const building = build?.repo === repo.name;
  const actions = el("td", "repo-actions");
  actions.append(
    _button("Switch", "switch", repo.name, !online || !!busy || !!build || chosen === current || !chosen),
    _button("Fetch", "fetch", repo.name, !online || !!busy || !!repo.error),
    building
      ? _button("Stop build", "stop-build", repo.name, !online)
      : _button("Build", "build", repo.name, !online || !!busy || !!build || !!repo.error),
  );
  const row = el("tr");
  const nameCell = el("td", "repo-name", repo.name);
  const selectCell = el("td");
  selectCell.append(select);
  row.append(nameCell, selectCell, el("td", "repo-changes", changes), actions);
  return row;
}

function _emptyRow(text) {
  const cell = el("td", "task-mono", text);
  cell.colSpan = 4;
  const row = el("tr");
  row.append(cell);
  return row;
}

function _render() {
  const { online, repos, build } = _state;
  const list = repos?.list ?? [];
  const key = JSON.stringify([online, repos, build, [..._choice]]);
  if (key === _key || !_els.list) return;
  _key = key;
  for (const repo of list) {
    if (_choice.get(repo.name) === (repo.branch ?? "")) _choice.delete(repo.name);
  }
  _els.workspace.textContent = repos ? `${repos.workspace}/src` : "";
  _els.busy.textContent = repos?.busy ? `${repos.busy}…` : build ? `${build.label}…` : "";
  _els.list.replaceChildren(
    ...(list.length
      ? list.map((repo) => _row(repo, repos.busy, build, online))
      : [_emptyRow(online ? "No git repositories found" : "Runner offline")]),
  );
}

export function initReposView(handlers) {
  _handlers = handlers;
  _els = {
    list: document.getElementById("repo-list"),
    workspace: document.getElementById("repo-workspace"),
    busy: document.getElementById("repo-busy"),
    log: document.getElementById("repo-log"),
    refresh: document.getElementById("repo-refresh"),
  };
  const controller = new AbortController();
  const { signal } = controller;
  _els.list?.addEventListener("change", (e) => {
    const select = e.target.closest("select[data-repo]");
    if (!select) return;
    _choice.set(select.dataset.repo, select.value);
    _render();
  }, { signal });
  _els.list?.addEventListener("click", (e) => {
    const button = e.target.closest("button[data-action]");
    if (!button) return;
    const repo = button.dataset.repo;
    if (button.dataset.action === "switch") _handlers.onSwitch(repo, _choice.get(repo));
    else if (button.dataset.action === "fetch") _handlers.onFetch(repo);
    else if (button.dataset.action === "build") _handlers.onBuild(repo);
    else if (button.dataset.action === "stop-build") _handlers.onStopBuild();
  }, { signal });
  _els.refresh?.addEventListener("click", () => _handlers.onRefresh(), { signal });
  _key = "";
  _render();
  return () => {
    controller.abort();
    _els = {};
    _handlers = null;
  };
}

export function renderRepos(online, status) {
  const proc = status?.running?.build;
  _state = {
    online,
    repos: status?.repos ?? null,
    build: proc ? { repo: proc.repo, label: `Building ${proc.repo}` } : null,
  };
  _render();
}

export function showRepoLines(lines, { reset }) {
  const log = _els.log;
  if (!log) return;
  if (reset) log.replaceChildren();
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 24;
  for (const line of lines) {
    const node = el("div", "task-line", line.text);
    if (/error|fatal|failed|aborted/i.test(line.text)) node.classList.add("task-line--error");
    log.append(node);
  }
  while (log.childElementCount > MAX_LOG_LINES) log.firstElementChild.remove();
  log.hidden = !log.childElementCount;
  if (atBottom || reset) log.scrollTop = log.scrollHeight;
}

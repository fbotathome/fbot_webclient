import os
import subprocess
from pathlib import Path

GIT_TIMEOUT_S = 20.0
FETCH_TIMEOUT_S = 90.0


def git(repo, *args, timeout=GIT_TIMEOUT_S):
    env = {k: v for k, v in os.environ.items() if k not in ("GIT_DIR", "GIT_WORK_TREE")}
    env.update(GIT_TERMINAL_PROMPT="0", LC_ALL="C")
    return subprocess.run(["git", "-C", str(repo), *args], stdin=subprocess.DEVNULL, capture_output=True,
                          text=True, timeout=timeout, env=env)


def _lines(result):
    return [l.strip() for l in result.stdout.splitlines() if l.strip()] if result.returncode == 0 else []


def find_repos(src_dir):
    src = Path(src_dir)
    if not src.is_dir():
        return []
    return sorted((p for p in src.iterdir() if (p / ".git").exists()), key=lambda p: p.name.lower())


def remote_only(local, remote_refs):
    names = set()
    for ref in remote_refs:
        _, _, name = ref.partition("/")
        if name and name != "HEAD" and name not in local:
            names.add(name)
    return sorted(names)


def repo_info(repo):
    repo = Path(repo)
    check = git(repo, "rev-parse", "--git-dir")
    if check.returncode != 0:
        return {"name": repo.name, "branch": None, "commit": None, "branches": [], "remote_branches": [],
                "changes": None, "error": (check.stderr.strip().splitlines() or ["not a git repository"])[0]}
    branch = _lines(git(repo, "symbolic-ref", "--short", "-q", "HEAD"))
    local = _lines(git(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads"))
    remotes = _lines(git(repo, "for-each-ref", "--format=%(refname:short)", "refs/remotes"))
    status = git(repo, "status", "--porcelain", "--untracked-files=no")
    head = _lines(git(repo, "rev-parse", "--short", "HEAD"))
    return {
        "name": repo.name,
        "branch": branch[0] if branch else None,
        "commit": head[0] if head else None,
        "branches": sorted(local),
        "remote_branches": remote_only(set(local), remotes),
        "changes": len(status.stdout.splitlines()) if status.returncode == 0 else None,
    }


def can_switch(info, branch):
    return (isinstance(branch, str) and not branch.startswith("-") and branch != info["branch"]
            and (branch in info["branches"] or branch in info["remote_branches"]))

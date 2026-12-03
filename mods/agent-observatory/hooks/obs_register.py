#!/usr/bin/env python3
"""Registers an agent session for Agent Observatory.

Called by each harness's session-start hook (Claude Code and Codex pass their
hook JSON on stdin; the Pi extension passes the session id as arguments).
It links the session to its hc terminal and to the trace of the run it belongs
to, then records that in ~/.local/state/herdr-observatory/sessions.jsonl.

The trace travels as hc labels, not environment (hc starts terminals with a
clean environment): a child reads obs.trace / obs.session from the nearest
registered ancestor terminal and labels its own terminal the same way. A root
(no registered ancestor) starts a trace named after its own session.

Prints nothing: Claude adds SessionStart stdout to the model's context.
Usage: obs_register.py <harness> [session_id [source]]
"""
import json
import os
import subprocess
import sys
import time

STATE = os.path.join(os.path.expanduser("~"), ".local", "state", "herdr-observatory")


def hc(*args):
    try:
        return subprocess.run(["hc"] + list(args), capture_output=True, text=True, timeout=5).stdout
    except Exception:
        return ""


def get(terminal):
    try:
        return json.loads(hc("get", terminal, "--json") or "{}")
    except ValueError:
        return {}


def main():
    harness = sys.argv[1] if len(sys.argv) > 1 else "unknown"
    payload = {}
    if len(sys.argv) > 2:
        sid = sys.argv[2]
        source = sys.argv[3] if len(sys.argv) > 3 else ""
    else:
        try:
            payload = json.load(sys.stdin)
        except ValueError:
            payload = {}
        sid = payload.get("session_id") or ""
        source = payload.get("source") or ""
    if not sid:
        return

    terminal = os.environ.get("HC_TERMINAL_ID") or None
    parent = parent_session = trace = None
    hops = []
    if terminal:
        me = get(terminal)
        own = me.get("labels") or {}
        parent = me.get("parent")
        # The nearest ancestor that is a registered agent (skips plain shells between them).
        p = parent
        while p and len(hops) < 8:
            hops.append(p)
            info = get(p)
            labels = info.get("labels") or {}
            if labels.get("obs.trace"):
                trace = labels["obs.trace"]
                parent_session = labels.get("obs.session")
                break
            p = info.get("parent")
        # A root keeps its run across /clear, /compact and resume; a fresh start begins a new one.
        if not trace and source and source != "startup":
            trace = own.get("obs.trace")
    if not trace:
        trace = os.environ.get("OBS_TRACE") or sid

    if terminal:
        labels = ["obs.trace=" + trace, "obs.session=" + sid, "obs.harness=" + harness]
        labels.append("obs.parent_session=" + (parent_session or ""))
        hc("label", terminal, *labels)

    record = {
        "ts": int(time.time() * 1000),
        "harness": harness,
        "session": sid,
        "source": source,
        "terminal": terminal,
        "parent_terminal": parent,
        "parent_session": parent_session,
        "trace": trace,
        "ancestors": hops,
        "cwd": payload.get("cwd") or os.getcwd(),
        "transcript": payload.get("transcript_path") or os.environ.get("PI_SESSION_FILE"),
    }
    os.makedirs(STATE, exist_ok=True)
    with open(os.path.join(STATE, "sessions.jsonl"), "a") as f:
        f.write(json.dumps(record) + "\n")


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass  # never break the agent's startup

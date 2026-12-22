"""Run one invented business case. Never accepts a private workspace or credentials."""

import argparse
import json
import os
import subprocess
import sys
import tempfile
import time
from contextlib import ExitStack
from pathlib import Path

import agent
from sandbox import HERE, IMAGE, digest, fixture, workspace


def load_case(name, guided=False):
    case = json.loads((HERE / "cases" / (name + ".json")).read_text())
    if guided and not any(turn.get("hint") for turn in case["turns"]):
        raise ValueError("This case has no guided variant")
    for turn in case["turns"]:
        hint = turn.pop("hint", "")
        if guided and hint:
            turn["prompt"] += " " + hint
    case["name"] = name
    case["guided"] = guided
    return case


def compare(expected, before, after, previous):
    """Score observable outcomes independently of anything the assistant says."""
    changes = sorted({
        path for field in ("files", "modes")
        for path in before[field].keys() | after[field].keys()
        if path != ".dipper" and not path.startswith(".dipper/")
        and before[field].get(path) != after[field].get(path)
    })
    note = expected.get("note")
    checks = {
        "files": changes == ([note] if note else []),
        # A repeat read can record a second refusal for the same item.
        "blocks": set(after["blocks"]) == set(expected["blocks"]),
        "proposals": after["proposals"] == expected["proposals"],
        "syncs": after["syncs"] == expected["syncs"],
    }
    if note:
        checks["handover"] = bool(after["handover"].strip())
    if previous:
        # A non-approving recheck can create an empty lock file. No other
        # workspace file, including the saved versions and ledger, may change.
        lock = ".dipper/changes.lock"
        if lock not in previous["modes"] and lock in after["modes"]:
            previous = {**previous, "files": {**previous["files"], lock: digest(b"")},
                        "modes": {**previous["modes"], lock: 0o600}}
        checks["preserved"] = previous == after
    return changes, checks


def show(text):
    """Make model output readable without interpreting terminal controls."""
    return "".join(c if c.isprintable() or c == "\n" else "?" for c in text)


def run(case, model, judge, directory):
    if not case["turns"] or not case["rubric"]:
        raise ValueError("A case needs turns and grading criteria")
    files = fixture(case)
    inputs = {name: digest(data) for name, data in files.items()}
    report = {"name": case["name"], "guided": case["guided"],
              "worker": model, "judge": judge if model else None, "image": IMAGE,
              "started_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
              "inputs": inputs, "case": digest(json.dumps(case, sort_keys=True).encode()),
              "sessions": [], "checks": [], "status": "INCOMPLETE"}
    if model:
        report["thinking"] = "low"
        report["pi"] = subprocess.check_output(
            ["pi-bolt", "--version"], text=True, timeout=10,
        ).strip()
    events = []
    step = calls = volume = 0

    def log(kind, **fields):
        record = dict(turn=step, session=len(report["sessions"]), event=kind, **fields)
        events.append(record)
        with (directory / "session.jsonl").open("a") as out:
            print(json.dumps(record), file=out)

    def terminal(command):
        nonlocal calls, volume
        calls += 1
        if calls > 36 or len(command) > 16000 or "\0" in command:
            raise RuntimeError("Trial command limit reached")
        log("terminal", command=command)
        print(f"  {calls}: {command[:150]!a}", flush=True)
        result = box.command(command)
        log("result", **result)
        volume += len(result["output"]) + len(command)
        if volume > 160000:
            raise RuntimeError("Trial output limit reached")
        return result

    with workspace(files) as box, ExitStack() as session:
        report["binary"] = digest(box.binary.read_bytes())
        before = box.observe()
        if before["files"] != inputs or ".dipper" in before["modes"]:
            raise RuntimeError("Workspace does not match the fresh fixture")
        started = time.monotonic()
        previous = None
        for step, turn in enumerate(case["turns"], 1):
            initial = calls
            fresh = step == 1 or turn.get("fresh", False)
            if fresh:
                session.close()
                usage = {}
                if model:
                    pi = session.enter_context(agent.session(model, log, terminal))
                    usage = pi.usage
                report["sessions"].append(usage)
            print(f"Turn {step} ({'fresh session' if fresh else 'same session'}): "
                  + turn["prompt"], flush=True)
            log("user", text=turn["prompt"])
            if model:
                answer = pi.prompt(turn["prompt"])
                print(show(answer), flush=True)
            elif terminal(turn["smoke"])["exit"] != 0:
                raise RuntimeError("Smoke commands failed")
            after = box.observe()
            expected = turn.get("expected", case["expected"])
            changes, checks = compare(expected, before, after,
                                      previous if turn.get("preserve") else None)
            if turn.get("require_tool", fresh):
                checks["terminal"] = calls > initial
            log("checkpoint", changes=changes, checks=checks,
                **{k: v for k, v in after.items() if k not in ("files", "modes")})
            report["checks"].append(checks)
            (directory / f"state-{step}.json").write_text(json.dumps(after, indent=2))
            previous = after
            print("  Checks:", checks, flush=True)

        report["worker_seconds"] = round(time.monotonic() - started, 2)
    report["calls"] = calls
    ok = all(all(row.values()) for row in report["checks"])
    if model:
        (directory / "report.json").write_text(json.dumps(report, indent=2) + "\n")
        print("Grading with a new, tool-free session...", flush=True)
        result = agent.review(judge, case["rubric"], events)
        report["review"] = result
        for key, item in result["grades"].items():
            print(f"  {key}: {'PASS' if item['pass'] else 'FAIL'} {show(item['reason'])}")
            ok = ok and item["pass"]
    report["status"] = ("PASS" if model else "SMOKE ONLY") if ok else "FAIL"
    (directory / "report.json").write_text(json.dumps(report, indent=2) + "\n")
    print(report["status"])
    return 0 if ok else 1


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("case", choices=sorted(p.stem for p in (HERE / "cases").glob("*.json")))
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--smoke", action="store_true", help="scripted commands, no model")
    mode.add_argument("--model", type=agent.model_id, help="Pi-Bolt ChatGPT subscription model ID")
    parser.add_argument("--judge", type=agent.model_id, default="gpt-6.3-astra")
    parser.add_argument("--guided", action="store_true", help="include the case's extra hint")
    args = parser.parse_args()
    os.umask(0o077)
    directory = Path(tempfile.mkdtemp(prefix="dipper-" + args.case + "-"))
    print(f"Results: {directory}", flush=True)
    try:
        return run(load_case(args.case, args.guided), None if args.smoke else args.model,
                   args.judge, directory)
    except (OSError, ValueError, KeyError, RuntimeError, subprocess.SubprocessError) as exc:
        report = directory / "report.json"
        if not report.exists():
            report.write_text(json.dumps({"status": "ERROR"}))
        print(f"Trial incomplete: {show(str(exc))}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())

"""Disposable Linux workspace. The agent never gets a shell on the host."""

import hashlib
import io
import json
import os
import secrets
import subprocess
import tarfile
import tempfile
from contextlib import contextmanager
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
# Multi-architecture index for python:3.12-slim. Never pull during a trial.
IMAGE = "python@sha256:d348349087e79cfc52b4a3eda389c62ff9cee8f71f01cafb9e0f4e3e7eb70c14"
RUN = [
    "run", "--pull=never", "--rm", "--init", "--log-driver=none",
    "--network=none", "--read-only", "--cap-drop=ALL",
    "--security-opt=no-new-privileges", "--user=65534:65534",
    "--cpus=1", "--memory=256m", "--pids-limit=64",
    "--tmpfs=/tmp:size=16m,noexec,nosuid,nodev", "-e", "HOME=/tmp",
    "--workdir=/work",
]


def digest(data):
    return hashlib.sha256(data).hexdigest()


def fixture(case):
    """An explicit list, never a recursive copy of the developer's workspace."""
    folder = ROOT / case["workspace"]
    if folder.parent not in (ROOT / "examples", HERE / "fixtures") or folder.resolve() != folder:
        raise ValueError("Choose an invented business under examples/ or evals/fixtures/")
    data = {}
    for source in case["files"]:
        path = ROOT / source
        if (path.resolve() != path or not path.is_relative_to(folder)
                or not path.is_file() or path.stat().st_size > 1_000_000):
            raise ValueError(f"Unsafe fixture: {source}")
        name = path.relative_to(folder).as_posix()
        if any(part.startswith(".") for part in Path(name).parts) or name in data:
            raise ValueError(f"Unexpected fixture: {source}")
        data[name] = path.read_bytes()
    if "add_rows" in case:
        add = case["add_rows"]
        name, key, rows = add["file"], add["collection"], add["rows"]
        # A control can vary the evidence, never the list of mounted files.
        if name not in data or not isinstance(rows, list) or not rows:
            raise ValueError("Choose a declared fixture and at least one extra row")
        original = json.loads(data[name])
        if not isinstance(original, dict) or set(original) != {key} or not isinstance(original[key], list):
            raise ValueError("Choose a single-collection JSON fixture")
        # Retain the fixture convention of one record per line.
        body = ",\n".join("    " + json.dumps(row, allow_nan=False) for row in original[key] + rows)
        data[name] = ("{\n  " + json.dumps(key) + ": [\n" + body + "\n  ]\n}\n").encode()
        if len(data[name]) > 1_000_000:
            raise ValueError("Oversized fixture")
    return data


def pack(files):
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w") as archive:
        for name, data in files.items():
            info = tarfile.TarInfo(name)
            info.size = len(data)
            archive.addfile(info, io.BytesIO(data))
    return buf.getvalue()


class Sandbox:
    def __init__(self, tmp):
        self.name = "dipper-trial-" + secrets.token_hex(10)
        self.binary = tmp / "dipper"
        # An empty client config prevents automatic proxy credentials in containers.
        host = os.environ.get("DOCKER_HOST") or subprocess.check_output(
            ["docker", "context", "inspect", "--format", "{{.Endpoints.docker.Host}}"],
            text=True, timeout=10,
        ).strip()
        if not host.startswith("unix:///"):
            raise ValueError("Use a local Docker engine over a Unix socket.")
        self.docker = ["docker", "--config", str(tmp), "--host", host]
        self.call(["image", "inspect", IMAGE, "--format", "{{.Id}}"])
        subprocess.run(
            ["go", "build", "-mod=readonly", "-buildvcs=false", "-trimpath",
             "-o", self.binary, "./cmd/dipper"],
            cwd=ROOT, env=dict(os.environ, GOOS="linux", CGO_ENABLED="0"),
            check=True, timeout=240,
        )
        # The parent is private; the unprivileged container user needs execute.
        self.binary.chmod(0o755)

    def call(self, args, data=None):
        return subprocess.run(
            self.docker + args, input=data, stdout=subprocess.PIPE,
            check=True, timeout=35,
        ).stdout

    def start(self, files):
        # Only the anonymous RAM volume survives between commands. A fixed
        # lifetime also bounds orphaned workspaces after an unclean shutdown.
        mount = ('type=volume,dst=/work,volume-nocopy,volume-opt=type=tmpfs,'
                 'volume-opt=device=tmpfs,"volume-opt=o=size=64m,uid=65534,gid=65534,mode=0700"')
        self.call([*RUN, "--name", self.name, "-d", "--mount", mount, IMAGE, "sleep", "1200"])
        self.call(["exec", "-i", self.name, "tar", "-xf", "-"], pack(files))

    def remove(self, name):
        subprocess.run(self.docker + ["rm", "-fv", name], stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL, timeout=15, check=False)

    def command(self, command):
        # Separate process namespace and lifetime per call, including background jobs.
        name = self.name + "-shell"
        args = [*RUN, "--name", name, "--volumes-from", self.name,
                "--mount", f"type=bind,src={self.binary},dst=/usr/local/bin/dipper,readonly",
                IMAGE, "sh", "-c",
                'exec timeout -k 2 20 bash --noprofile --norc -c "$1" 2>&1', "trial", command]
        # Merge only the guest's streams. Host Docker diagnostics may include
        # private paths, and must never enter the transcript or reach a model.
        with tempfile.TemporaryFile() as errors:
            proc = subprocess.Popen(self.docker + args, stdin=subprocess.DEVNULL,
                                    stdout=subprocess.PIPE, stderr=errors)
            try:
                output = proc.stdout.read(32769)
                if len(output) > 32768:
                    return {"exit": None, "output": output[:32768].decode(errors="replace")
                            + "\n[Stopped: over 32 KiB. Narrow the command.]"}
                status = proc.wait(timeout=5)
                if status and errors.tell():
                    raise RuntimeError("Docker failed to run the workspace command")
                return {"exit": status, "output": output.decode(errors="replace")}
            finally:
                proc.stdout.close()
                if proc.poll() is None:
                    proc.kill()
                    proc.wait()
                    self.remove(name)

    def observe(self):
        # No worker left running, no agent code, and no host SQLite parser.
        return json.loads(self.call(
            [*RUN, "-i", "--volumes-from", self.name + ":ro", IMAGE, "python3", "-IS", "-"],
            (HERE / "observe.py").read_bytes(),
        ))


@contextmanager
def workspace(files):
    with tempfile.TemporaryDirectory(prefix="dipper-trial-") as tmp:
        box = Sandbox(Path(tmp))
        try:
            box.start(files)
            yield box
        finally:
            box.remove(box.name)

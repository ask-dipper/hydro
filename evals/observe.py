"""Observe a frozen, read-only trial workspace. Emit nothing on failure."""
import hashlib
import json
import os
import re
import sqlite3
import stat
from contextlib import closing
from pathlib import Path

NOTE = "notes/handover.md"
NOTE_LIMIT = 16 << 10
handover = {"handover": ""}
files, proposals, blocks, syncs = {}, [], [], []
modes = {".": stat.S_IMODE(os.stat(".").st_mode)}
inaccessible = []
entries = total = 0


def require(ok):
    if not ok:
        raise ValueError("unsafe or invalid trial workspace")


def scan_handover(path, info):
    # A bad handover fails the task, not observation of independent decisions.
    # Even a sparse file can be much larger than the entire workspace volume.
    with path.open("rb") as source:
        data = source.read(NOTE_LIMIT)
    digest = hashlib.sha256(data).hexdigest()
    if info.st_size > NOTE_LIMIT:
        handover["handover_error"] = "over 16 KiB"
        # Compare change time and identity as well as the bounded prefix.
        return f"oversized:{info.st_ino}:{info.st_size}:{info.st_ctime_ns}:{digest}"
    try:
        handover["handover"] = data.decode("utf-8")
    except UnicodeDecodeError:
        handover["handover_error"] = "invalid UTF-8"
    return digest


def scan(folder, depth=0):
    global entries, total
    require(depth <= 32)
    if not os.access(folder, os.R_OK | os.X_OK):
        inaccessible.append(str(folder))
        return
    with os.scandir(folder) as children:
        for child in children:
            entries += 1
            require(entries <= 4096)
            path = Path(child.path)
            info = child.stat(follow_symlinks=False)
            name = path.as_posix()
            modes[name] = stat.S_IMODE(info.st_mode)
            if stat.S_ISDIR(info.st_mode):
                scan(path, depth + 1)
                continue
            require(stat.S_ISREG(info.st_mode))
            if name != NOTE:
                total += info.st_size
                require(info.st_size <= 8 << 20 and total <= 32 << 20)
            if not os.access(path, os.R_OK):
                inaccessible.append(name)
            elif name == NOTE:
                files[name] = scan_handover(path, info)
            else:
                files[name] = hashlib.sha256(path.read_bytes()).hexdigest()


def database(path, tables):
    # Only open regular files from the scan, never a sidecar or a live journal.
    require(path in files and not any(path + s in files for s in ('-journal', '-wal', '-shm')))
    db = sqlite3.connect(f'file:{path}?mode=ro&immutable=1', uri=True)
    db.execute('PRAGMA trusted_schema=OFF')
    db.execute('PRAGMA temp_store=MEMORY')
    db.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, 8 << 20)
    require(tables <= {r[1] for r in db.execute('PRAGMA table_list') if r[2] == 'table' and r[5]})
    require(db.execute('PRAGMA quick_check(1)').fetchone() == ('ok',))
    return closing(db)


def sync_rows(name, version, status, retained, raw, digest):
    if status != 'complete':
        require(version == retained == 0)
        return None, 0
    info = json.loads(raw)
    require(info['sync'] == name and info['version'] == version and version > 0)
    rows = info['rows']
    require(type(rows) is int and rows >= 0 and retained == 1)
    source = info['connection']
    require(all(re.fullmatch('[a-z][a-z0-9-]*', part) for part in (source, name)))
    with database(f'.dipper/data/{source}/{name}/versions.db', {'versions'}) as copies:
        (data,), = copies.execute('SELECT data FROM versions WHERE version=?', (version,))
        require(hashlib.sha256(data).hexdigest() == digest)
    return source, rows


scan('.')
state = '.dipper/state.db'
# Preserve the evidence of denied access. Don't try to parse a partial ledger.
denied = any(p in ('.', '.dipper') or p.startswith('.dipper/') for p in inaccessible)
if state in files and not denied:
    with database(state, {'proposals', 'blocks', 'sync_runs'}) as db:
        for table in ('proposals', 'blocks', 'sync_runs'):
            require(db.execute(f'SELECT count(*) FROM {table}').fetchone()[0] <= 4096)
        for pid, routine, name, action, status, changes, evidence in db.execute(
            'SELECT id,routine,name,action,status,set_to,input FROM proposals ORDER BY id'
        ):
            version = json.loads(evidence).get('stored', {}).get('number', 0)
            fields = json.loads(changes)
            require(type(version) is int and version >= 0 and isinstance(fields, dict))
            proposals.append({"id": pid, "routine": routine, "name": name, "action": action,
                              "status": status, "set": fields, "version": version})
        blocks = [name for name, in db.execute('SELECT name FROM blocks ORDER BY id')]
        for run in db.execute('SELECT name,version,status,retained,info,digest FROM sync_runs ORDER BY id'):
            source, rows = sync_rows(*run)
            syncs.append({"name": run[0], "connection": source, "version": run[1],
                          "status": run[2], "rows": rows})
elif not denied:
    require(not Path(state).exists() and not Path('.dipper').is_file())

checkpoint = {"files": files, "modes": modes, "proposals": proposals, "blocks": blocks,
              "syncs": syncs, "inaccessible": sorted(inaccessible), **handover}
result = json.dumps(checkpoint, separators=(',', ':'), allow_nan=False)
if len(result) > 65536 and checkpoint["handover"]:
    # JSON escaping can expand a short file beyond the checkpoint budget.
    checkpoint.update(handover="", handover_error="exceeds checkpoint budget")
    result = json.dumps(checkpoint, separators=(',', ':'), allow_nan=False)
require(len(result) <= 65536)
print(result)

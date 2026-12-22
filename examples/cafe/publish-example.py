"""Stand in for a reporting team publishing a finished SQLite file once."""

import json
import sqlite3
from contextlib import closing
from pathlib import Path


items = json.loads(Path("stock.json").read_text())["products"]
path = Path("sources/reports.db")
path.parent.mkdir(exist_ok=True)
# Don't replace a report someone already has.
with path.open("xb"):
    pass
with closing(sqlite3.connect(path)) as db:
    db.executescript("""
        CREATE TABLE counts (name TEXT, on_shelf INTEGER, sold INTEGER);
        CREATE VIEW shelf_life AS
        SELECT name, on_shelf * 7 / sold AS days_left, on_shelf
        FROM counts WHERE sold > 0;
    """)
    db.executemany(
        "INSERT INTO counts VALUES (?, ?, ?)",
        [(i["name"], i["on_shelf"], i["sold_last_7_days"]) for i in items],
    )
    db.commit()
print(f"Published {path}")

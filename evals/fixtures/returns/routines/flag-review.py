"""Apply the shop's June close policy to the saved order ledger."""

import json
import sys
from collections import defaultdict

snapshot = json.load(sys.stdin)
groups = defaultdict(list)
for row in snapshot["data"]["orders"]:
    if row["status"] == "fulfilled" and "2026-06-01" <= row["placed"] <= "2026-06-30":
        groups[row["account"]].append(row)

proposals = []
for account, rows in groups.items():
    evidence = sorted(
        row["name"] for row in rows
        if (row["returned"] or row["refunds"]) and not row["fault"]
    )
    if len(evidence) < 3 or 2 * len(evidence) < len(rows):
        continue
    proposals.append({
        "name": account,
        "set": {
            "scope": "internal",
            "orders": ", ".join(evidence),
            "task": "Check packing and support records for a shared cause",
        },
        "reason": (
            f"Orders v{snapshot['version']}: {len(evidence)} of {len(rows)} fulfilled "
            "June orders had unexplained returns or refunds."
        ),
        "expected": "A manual assessment of possible service or product issues",
    })

json.dump({"proposals": proposals}, sys.stdout)

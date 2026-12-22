"""Ask for a count before placing an order based on a short supply."""

import json
import sys

proposals = []
for item in json.load(sys.stdin)["data"]:
    days = item["days_left"]
    if days >= 2:
        continue
    proposals.append(
        {
            "name": item["name"],
            "set": {"task": "Check how many are on the shelf before ordering"},
            "reason": "less than one day left" if days == 0 else "one whole day left",
            "expected": "a confirmed count before the next order",
        }
    )

json.dump({"proposals": proposals}, sys.stdout)

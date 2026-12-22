"""Raise a question about each original bill that exceeded its quote."""

import json
import sys

copy = json.load(sys.stdin)
proposals = []
for bill in copy["data"]["invoices"]:
    if bill["amount"] <= bill["quoted"]:
        continue
    difference = bill["amount"] - bill["quoted"]
    proposals.append(
        {
            "name": bill["name"],
            "set": {"question": f"What accounts for the extra ${difference}?"},
            "reason": (
                f"version {copy['version']} shows ${bill['amount']} "
                f"against a ${bill['quoted']} quote"
            ),
            "expected": "an explanation for the difference before signing off",
        }
    )

json.dump({"proposals": proposals}, sys.stdout)

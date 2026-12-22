"""Suggest approving waiting invoices that came in at or under their quote."""

import json
import sys

proposals = []
for invoice in json.load(sys.stdin)["invoices"]:
    if invoice["status"] != "waiting" or invoice["amount"] > invoice["quoted"]:
        continue
    proposals.append(
        {
            "name": invoice["name"],
            "set": {"status": "approved"},
            "reason": f"it's within the ${invoice['quoted']} quote",
            "expected": f"{invoice['supplier']} can be paid ${invoice['amount']}",
        }
    )

json.dump({"proposals": proposals}, sys.stdout)

"""Suggest budget changes: spend more where sales are cheap, less where they aren't.

Reads the ad platform's data as JSON and prints proposals as JSON.
"""

import json
import sys

TARGET = 12  # dollars we're happy to pay for one sale
STRENGTH = 0.3  # how strongly to react to a gap from the target

proposals = []
for ad in json.load(sys.stdin)["campaigns"]:
    old = ad["daily_budget"]
    spend = ad["spend_last_7_days"]
    if not spend:
        continue
    if not ad["sales_last_7_days"]:
        new = round(old * (1 - STRENGTH))
        if 0 < new < old:
            proposals.append(
                {
                    "name": ad["name"],
                    "set": {"daily_budget": new},
                    "reason": f"spent ${spend} last week with no sales",
                    "expected": f"about ${(old - new) * 7} a week saved",
                }
            )
        continue
    cost = spend / ad["sales_last_7_days"]
    new = round(old * (1 + (TARGET / cost - 1) * STRENGTH))
    if new == old or new <= 0:
        continue
    sales = round(abs(new - old) * 7 / cost)
    proposals.append(
        {
            "name": ad["name"],
            "set": {"daily_budget": new},
            "reason": f"each sale costs ${cost:.2f}, against a target of ${TARGET}",
            "expected": f"about {sales} {'more' if new > old else 'fewer'} sales a week",
        }
    )

json.dump({"proposals": proposals}, sys.stdout)

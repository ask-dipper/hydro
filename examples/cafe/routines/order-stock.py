"""Suggest an order for anything with less than a week left, enough for two weeks."""

import json
import sys

stock = json.load(sys.stdin)
on_the_way = {o["product"] for o in stock["orders"] if not o.get("arrived")}

proposals = []
for p in stock["products"]:
    weekly, left = p["sold_last_7_days"], p["on_shelf"]
    if left >= weekly or p["name"] in on_the_way:
        continue
    quantity = weekly * 2 - left
    proposals.append(
        {
            # One order for each product and stock count, so it can't be placed twice.
            "name": f"{p['name']}, count of {stock['counted_on']}",
            "set": {
                "product": p["name"],
                "quantity": quantity,
                "cost": round(quantity * p["unit_cost"], 2),
            },
            "reason": f"{left} left, and {weekly} sold last week",
            "expected": "enough for about two weeks",
        }
    )

json.dump({"proposals": proposals}, sys.stdout)

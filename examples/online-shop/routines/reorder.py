"""Top up a single pool of stock. All active locations can share units."""

import json
import sys
from collections import Counter
from datetime import date

answer = json.load(sys.stdin)
data = answer["data"]
days = (date.fromisoformat(answer["toExclusive"]) - date.fromisoformat(answer["from"])).days

# Sales are store-wide. Count each row once, not once per location.
sold = Counter()
unknown = set()
seen = set()
for row in data["sales"]:
    variant = row["variantId"]
    key = variant, row["date"]
    shipped, returned = row.get("fulfilled"), row.get("returned")
    if (key in seen or type(shipped) is not int or type(returned) is not int
            or not 0 <= returned <= shipped):
        unknown.add(variant)
        continue
    seen.add(key)
    sold[variant] += shipped - returned

proposals, skipped = [], []
for product in data["variants"]:
    variant, title = product["id"], product["title"]
    if product.get("tracked") is not True:
        skipped.append(f"{title}: inventory is not tracked")
        continue
    if variant in unknown:
        skipped.append(f"{title}: sales are incomplete")
        continue
    levels = product.get("inventory") or []
    available = {level.get("locationId"): level.get("available") for level in levels}
    if (not levels or len(available) != len(levels)
            or any(not key or type(n) is not int for key, n in available.items())):
        skipped.append(f"{title}: missing or repeated location readings")
        continue
    left = sum(available.values())
    quantity = max(0, sold[variant] - left)
    if quantity == 0:
        continue
    coverage = "1 location" if len(available) == 1 else f"{len(available)} locations"
    proposals.append({
        # The same variant cannot be added twice to the open orders file.
        "name": variant,
        "set": {"product": title, "quantity": quantity},
        "reason": (f"{sold[variant]} sold in {days} days after returns, "
                   f"{left} available across {coverage}"),
        "expected": f"enough for about {days} days at that rate",
    })

json.dump({"proposals": proposals, "skipped": skipped}, sys.stdout)

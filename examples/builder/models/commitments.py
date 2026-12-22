"""Extract explicitly marked actions, without assigning work to anyone."""

from datetime import date


def calculate(inputs):
    actions = []
    for note in inputs["notes"]:
        # Keep pasted Unicode separators inside the original passage.
        body = note["body"].replace("\r\n", "\n").replace("\r", "\n")
        for line, passage in enumerate(body.split("\n"), 1):
            text = passage.strip()
            if not text.startswith("- [ ]"):
                continue
            action, *tags = [part.strip() for part in text[5:].split("|")]
            if not action:
                raise ValueError("An unchecked box needs an action")

            details = {}
            for tag in tags:
                key, _, value = tag.partition(":")
                key, value = key.strip(), value.strip()
                if key not in ("owner", "due") or key in details or not value:
                    raise ValueError("Use owner: name or due: YYYY-MM-DD once each")
                if key == "due" and date.fromisoformat(value).isoformat() != value:
                    raise ValueError("Use YYYY-MM-DD")
                details[key] = value

            actions.append({
                "page": note["page"],
                "revision": note["revision"],
                "line": line,
                "passage": passage,
                "action": action,
                "owner": details.get("owner"),
                "due": details.get("due"),
                "status": "unconfirmed",
            })
    return actions

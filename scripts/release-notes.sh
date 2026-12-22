#!/bin/sh
# Print one version's section of CHANGELOG.md. Fails if it is missing or empty.
# Usage: scripts/release-notes.sh v0.1.0
set -eu
notes=$(awk -v heading="## [${1#v}]" '
	index($0, "## ") == 1 { found = index($0, heading) == 1; next }
	/^\[[^]]*\]: / { next }
	found
' CHANGELOG.md)
if [ -z "$(printf %s "$notes" | tr -d '[:space:]')" ]; then
	echo "CHANGELOG.md has no notes for $1" >&2
	exit 1
fi
printf '%s\n' "$notes"

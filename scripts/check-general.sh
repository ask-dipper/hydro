#!/bin/sh
# Dipper's code must not know what business it's in. That belongs in workspace
# files or in the connector that speaks to that system. This catches the words, and the examples catch the design.
if grep -rniE --include='*.go' 'campaign|budget|invoice|supplier|stock|product|customer|\bads?\b|\bprices?\b' cmd internal test; then
	echo "These words belong in workspace files, not in Go code." >&2
	exit 1
fi

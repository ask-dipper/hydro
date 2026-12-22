#!/bin/sh
# Print the latest stable tag reachable from HEAD, or v0.0.0 if there is none.
git describe --tags --abbrev=0 --match 'v[0-9]*' --exclude '*-*' 2>/dev/null || echo v0.0.0

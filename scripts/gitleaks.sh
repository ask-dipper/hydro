#!/bin/sh
# Run the pinned version of gitleaks. The hook, Justfile and CI all use this.
exec go run github.com/zricethezav/gitleaks/v8@v8.30.1 "$@"

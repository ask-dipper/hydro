golangci := "go run github.com/golangci/golangci-lint/v2/cmd/golangci-lint@" + trim(read(".golangci-lint-version"))
goreleaser := "go run github.com/goreleaser/goreleaser/v2@v2.20.6"

# List the available tasks
default:
    @just --list

# Turn on the pre-commit secret check (once per clone)
setup:
    git config core.hooksPath .githooks

# Build bin/dipper
build:
    go build -o bin/dipper ./cmd/dipper

# Copy the examples to playground/, which Git ignores, to try things out
play: build
    mkdir -p playground
    for b in online-shop cafe builder; do [ -e playground/$b ] || cp -R examples/$b playground/; done
    @echo 'Now try: cd playground/cafe && ../../bin/dipper order-stock'

# Format the code
fmt:
    {{golangci}} fmt

# Lint, including formatting
lint:
    {{golangci}} run
    go mod tidy -diff
    scripts/check-general.sh

# Run all tests
test:
    go test -race ./...

# Look for secrets in the Git history and staged changes
secrets:
    scripts/gitleaks.sh git --redact --no-banner --verbose
    scripts/gitleaks.sh git --staged --redact --no-banner --verbose

# Lint, test and look for secrets
check: lint test secrets

# Build release archives into dist/ without publishing
snapshot:
    {{goreleaser}} check
    GORELEASER_CURRENT_TAG=$(scripts/latest-stable.sh) {{goreleaser}} release --snapshot --clean

golangci := "go run github.com/golangci/golangci-lint/v2/cmd/golangci-lint@" + trim(read(".golangci-lint-version"))

default:
    @just --list

# Enable the pre-commit secret check, and `dipper` in this folder if direnv is installed. Run once per clone.
setup:
    git config core.hooksPath .githooks
    if command -v direnv >/dev/null; then direnv allow; fi

# Preview the first job against an invented store.
demo:
    scripts/demo.sh

# Prove that an agent in its own Linux account cannot approve. Needs Docker.
test-accounts:
    scripts/test-accounts.sh

fmt:
    {{golangci}} fmt

lint:
    {{golangci}} run
    go mod tidy -diff

test:
    go test -race ./...

secrets:
    scripts/gitleaks.sh git --redact --no-banner --verbose
    scripts/gitleaks.sh git --staged --redact --no-banner --verbose

check: lint test secrets

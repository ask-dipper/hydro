golangci := "go run github.com/golangci/golangci-lint/v2/cmd/golangci-lint@" + trim(read(".golangci-lint-version"))

default:
    @just --list

# Enable the pre-commit secret check once per clone.
setup:
    git config core.hooksPath .githooks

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

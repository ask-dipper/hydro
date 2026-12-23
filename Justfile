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

# Prove that an agent in its own container can do the job and nothing else. Needs Docker.
test-agent:
    scripts/test-agent.sh

# Ask a scripted agent to do the first job. Repeating a run ID returns the same answer. Needs Docker.
ask-agent RUN REQUEST="What is sold out? Propose removing it.":
    docker compose -f agent/compose.yaml run --build --rm --quiet-build stock-bot {{quote(RUN)}} {{quote(REQUEST)}}

# Save an OpenAI key in the macOS keychain. Asks for it without showing it.
save-openai-key:
    @scripts/save-openai-key.sh

# Ask an agent with a real OpenAI model, in the invented store. This costs money. Needs Docker and a key.
ask-openai RUN REQUEST="What is sold out? Propose removing it.":
    scripts/ask-openai.sh {{quote(RUN)}} {{quote(REQUEST)}}

# Save a Shopify app's login for a development store in the macOS keychain, such as `just save-shopify-login my-test-store`.
save-shopify-login STORE:
    @scripts/shopify.sh login {{quote(STORE)}}

# Connect Dipper to a development store. COLLECTION is the number at the end of its admin address.
serve-shopify STORE COLLECTION:
    @scripts/shopify.sh serve {{quote(STORE)}} {{quote(COLLECTION)}}

# Ask an agent with a real OpenAI model, in a development store. This costs money. Needs Docker and both logins.
ask-shopify STORE COLLECTION RUN REQUEST="What is sold out? Propose removing it.":
    @scripts/shopify.sh ask {{quote(STORE)}} {{quote(COLLECTION)}} {{quote(RUN)}} {{quote(REQUEST)}}

# Wake that agent as a file in triggers/ says: when something new sells out, or for `reorder`, at set times. Each wake costs money. Ctrl-C stops it.
watch-shopify STORE COLLECTION TRIGGER="hide":
    @scripts/shopify.sh watch {{quote(STORE)}} {{quote(COLLECTION)}} {{quote(TRIGGER)}}

# Do the same in the background until `just stop-shopify`, even after a restart.
start-shopify STORE COLLECTION TRIGGER:
    @scripts/shopify.sh start {{quote(STORE)}} {{quote(COLLECTION)}} {{quote(TRIGGER)}}

# Show what the agent did in the background.
logs-shopify STORE:
    @scripts/shopify.sh logs {{quote(STORE)}}

# Decide on what that agent proposed: list what is waiting, or show, approve, reject or apply a proposal.
[positional-arguments]
owner-shopify STORE ACTION *ID:
    @scripts/shopify.sh owner "$@"

# Stop everything running for a development store. Its records are kept.
stop-shopify STORE:
    @scripts/shopify.sh stop {{quote(STORE)}}

# Put a development store's test products, stock and deliveries back to a known state. Changes only stores Shopify says are for development.
restore-test-store STORE:
    @scripts/test-store/restore.sh {{quote(STORE)}}

# Give a development store 60 days of invented past orders, at five a minute. Needs an app of its own; see the script.
fill-test-store STORE:
    @scripts/test-store/orders.sh {{quote(STORE)}}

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

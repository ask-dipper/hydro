package cli

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/ask-dipper/dipper/internal/item"
	"github.com/ask-dipper/dipper/internal/jsonfile"
	"github.com/ask-dipper/dipper/internal/state"
)

var errUnknown = errors.New("the outcome is unknown")

const checkUsage = `Use dipper check 2. Only if the outcome can't be verified, add --confirm made or --confirm not-made and --reason "how you checked".`

func (e Env) check(ctx context.Context, args []string) int {
	id, ok := number(args)
	if !ok || (len(args) != 1 && len(args) != 5) {
		return e.misused(checkUsage)
	}
	var confirmed, reason string
	if len(args) == 5 {
		confirmed, reason = args[2], strings.TrimSpace(args[4])
		if args[1] != "--confirm" || (confirmed != "made" && confirmed != "not-made") || args[3] != "--reason" || item.Identity(reason) == "" {
			return e.misused(checkUsage)
		}
	}
	return e.result(e.withState(ctx, func(store *state.Store) error {
		missing := fmt.Errorf("there is no proposal #%d in this folder", id)
		if store == nil {
			return missing
		}
		journal, err := jsonfile.Lock(e.Dir)
		if err != nil {
			return err
		}
		defer func() { _ = journal.Close() }()
		r, err := store.Record(ctx, id, false)
		if errors.Is(err, state.ErrNotFound) {
			return missing
		}
		if err != nil {
			return err
		}
		if r.Status != state.Sending {
			if confirmed != "" {
				return fmt.Errorf("#%d has no unresolved attempt; the record cannot be changed", id)
			}
			e.printf("#%d: %s. There is no interrupted change to check.\n", id, resultLabel(r.Status))
			return nil
		}
		e.show(r.Proposal)
		receipt, receiptErr := journal.Receipt(r.Attempt.Receipt, r.Attempt.Destination)
		var made bool
		verifyErr := receiptErr
		if verifyErr == nil {
			made, verifyErr = receipt.Check()
		}
		var evidence string
		switch {
		case verifyErr != nil && confirmed == "":
			return fmt.Errorf("#%d: %w: %w. Verify independently before confirming. %s", id, errUnknown, verifyErr, checkUsage)
		case verifyErr != nil:
			made = confirmed == "made"
			evidence = "Manually confirmed " + confirmed + ": " + reason
		case confirmed != "":
			return fmt.Errorf("#%d has a verifiable receipt; use dipper check %d without --confirm", id, id)
		case made:
			evidence = "The file receipt matches the original destination."
		default:
			evidence = "The staged file was never delivered."
		}
		if err := store.Resolve(ctx, id, made, evidence, account()); err != nil {
			return err
		}
		if receiptErr == nil {
			e.forgetReceipt(receipt)
		}
		outcome := "not made"
		if made {
			outcome = "made"
		}
		e.printf("#%d was %s. Recorded the outcome without repeating the change.\n", id, outcome)
		return nil
	}))
}

func (e Env) forgetReceipt(receipt jsonfile.Receipt) {
	if err := receipt.Forget(); err != nil {
		_, _ = fmt.Fprintln(e.Stderr, "The outcome is recorded, but a temporary file receipt remains:", clean(err.Error()))
	}
}

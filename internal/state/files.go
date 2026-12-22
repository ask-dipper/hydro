package state

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"

	"github.com/ask-dipper/dipper/internal/query"
)

// Never assume an earlier waiting proposal with no file fingerprint still
// has the same input. Completed and interrupted changes keep their records.
const fileSchema = `ALTER TABLE proposals ADD COLUMN file_batch TEXT NOT NULL DEFAULT '';
 ALTER TABLE proposals ADD COLUMN file_digest TEXT NOT NULL DEFAULT '';
 ALTER TABLE proposals ADD COLUMN file_written TEXT NOT NULL DEFAULT '';
 ALTER TABLE proposals ADD COLUMN follows INTEGER NOT NULL DEFAULT 0;
 UPDATE proposals SET status='replaced',ended_at=?,comment='The original file reading was not recorded. Run the routine again.'
 WHERE status='waiting' AND input='';
 PRAGMA user_version=11;`

// expectedInput keeps the original reading intact for history. Only a
// confirmed change in this batch can advance the expected file contents.
func (p Proposal) expectedInput() query.Evidence {
	input := p.Input
	if input.File && p.fileDigest != "" {
		input.Digest = p.fileDigest
	}
	return input
}

// After Suggest has replaced earlier proposals, every remaining waiting
// proposal of this routine belongs to this run, including reused numbers.
func groupFileReads(ctx context.Context, tx *sql.Tx, routine string, input query.Evidence) error {
	if input.Digest == "" || input.Name == "" {
		return errors.New("missing file fingerprint")
	}
	_, err := tx.ExecContext(ctx, `UPDATE proposals SET file_batch=?,file_digest=? WHERE routine=? AND status=?`, rand.Text(), input.Digest, routine, Waiting)
	return err
}

// TrackFileEdit records the exact transition before renaming the staged
// file. A failure, interrupted rename or unknown outcome cannot advance a
// peer's input. No file contents are kept. The receipt identifies the write.
func (s *Store) TrackFileEdit(ctx context.Context, id int64, receipt, before, after string) error {
	if receipt == "" || before == "" || after == "" {
		return errors.New("missing file evidence")
	}
	result, err := s.db.ExecContext(ctx, `UPDATE proposals SET file_written=? WHERE id=? AND status=? AND receipt=?
 AND file_batch<>'' AND file_digest=? AND file_written=''`, after, id, Sending, receipt, before)
	if err != nil {
		return err
	}
	if n, err := result.RowsAffected(); err != nil || n == 1 {
		return err
	}
	return errors.New("the input file changed during approval; run the routine again")
}

// Only the exact output of a made change is permitted, and only for the
// other independent decisions suggested together on that same reading.
func advancePeers(ctx context.Context, tx *sql.Tx, id int64) error {
	_, err := tx.ExecContext(ctx, `UPDATE proposals AS peer SET file_digest=made.file_written,follows=made.id
 FROM proposals AS made WHERE made.id=? AND made.file_written<>'' AND made.file_batch<>''
 AND peer.status='waiting' AND peer.file_batch=made.file_batch AND peer.file_digest=made.file_digest
 AND peer.routine=made.routine AND peer.target=made.target`, id)
	return err
}

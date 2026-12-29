-- Image attachments for notes and tasks. Files live in Cloudinary;
-- this table stores their metadata and which note/task they belong to.
CREATE TABLE IF NOT EXISTS attachments (
  id                BIGSERIAL PRIMARY KEY,
  workspace_id      INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  note_id           BIGINT REFERENCES notes(id) ON DELETE CASCADE,
  task_id           INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
  uploaded_by       INTEGER REFERENCES users(id) ON DELETE SET NULL,
  public_id         TEXT NOT NULL UNIQUE,
  secure_url        TEXT NOT NULL,
  format            TEXT,
  width             INTEGER,
  height            INTEGER,
  bytes             INTEGER,
  original_filename TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT attachments_one_parent CHECK ((note_id IS NULL) <> (task_id IS NULL))
);

CREATE INDEX IF NOT EXISTS attachments_note_id_idx ON attachments (note_id) WHERE note_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS attachments_task_id_idx ON attachments (task_id) WHERE task_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS attachments_workspace_id_idx ON attachments (workspace_id);

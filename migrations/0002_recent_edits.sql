-- The ids of the latest edits, newest first, so a retried edit isn't applied twice.
ALTER TABLE routines ADD COLUMN recent TEXT NOT NULL DEFAULT '';

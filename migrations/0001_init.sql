CREATE TABLE people (
  slot INTEGER PRIMARY KEY CHECK (slot IN (0, 1)),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 30)
) STRICT;

CREATE TABLE routines (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 12 AND 24),
  doc TEXT NOT NULL CHECK (json_valid(doc)),
  version INTEGER NOT NULL CHECK (version > 0),
  -- The ids of the latest edits, newest first, so a retried edit isn't applied twice.
  recent TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
) STRICT;

-- Account sync (src/server/accountSync.ts). An account is a hash of the
-- Google account id: no name, email or Google id is stored here.
CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  -- Random per copy. Deleting the copy and starting again gives a new one, so
  -- a device that synced with the old copy knows not to put it back by itself.
  gen TEXT NOT NULL,
  -- Goes up by one with every accepted push.
  seq INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL DEFAULT 0,
  -- The push that last changed this row; ties the two statements of a push together.
  push TEXT,
  -- Items written today, so one account can't use up the whole site's daily writes.
  day INTEGER NOT NULL DEFAULT 0,
  writes INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;

-- One row per note, folder, set, quiz, presentation, set progress or picture.
-- A deleted item keeps its row with no value, so other devices learn of it.
CREATE TABLE items (
  account TEXT NOT NULL,
  key TEXT NOT NULL,
  seq INTEGER NOT NULL,
  size INTEGER NOT NULL,
  value TEXT,
  PRIMARY KEY (account, key)
) WITHOUT ROWID;

CREATE INDEX items_by_seq ON items (account, seq, key, size);

-- The AI keys a learner saved, with their connections, sealed by the Worker
-- (src/server/accountSync.ts). In the account's own row, so deleting the
-- account's copy deletes them too.
ALTER TABLE accounts ADD COLUMN ai_keys TEXT;
-- Goes up by one with every change; 0 means none were ever saved.
ALTER TABLE accounts ADD COLUMN ai_keys_v INTEGER NOT NULL DEFAULT 0;

/**
 * Migration 042: secret chat handshake state on `chats`.
 *
 * Idempotency: each guarded ALTER runs only when the column is absent.
 */
export const migration042SecretChats = {
  version: 42,
  up: ({ db, hasColumn }) => {
    if (!hasColumn("chats", "secret_state")) {
      db.run("ALTER TABLE chats ADD COLUMN secret_state TEXT");
    }
    if (!hasColumn("chats", "secret_initiator_key")) {
      db.run("ALTER TABLE chats ADD COLUMN secret_initiator_key TEXT");
    }
    if (!hasColumn("chats", "secret_responder_key")) {
      db.run("ALTER TABLE chats ADD COLUMN secret_responder_key TEXT");
    }
  },
};

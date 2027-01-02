export const migration043MessageReactions = {
  version: 43,
  async up({ db }) {
    await db.run(`CREATE TABLE IF NOT EXISTS message_reactions (
      message_id TEXT NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      emoji TEXT NOT NULL,
      PRIMARY KEY (message_id, user_id)
    )`);
    await db.run("CREATE INDEX IF NOT EXISTS idx_message_reactions_user ON message_reactions(user_id)");
  },
};

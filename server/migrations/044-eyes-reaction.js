export const migration044EyesReaction = {
  version: 44,
  async up({ db }) {
    await db.run("UPDATE message_reactions SET emoji = '👀' WHERE emoji = '👁️'");
  },
};

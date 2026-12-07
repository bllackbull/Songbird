export const SECRET_CHAT_TYPE = "secret_dm";

export function isSecretChatType(value) {
  return value === SECRET_CHAT_TYPE;
}

export function isSecretChat(chat) {
  return Boolean(chat) && isSecretChatType(chat.type);
}

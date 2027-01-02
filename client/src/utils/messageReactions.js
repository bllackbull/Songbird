import { resolveServerMessageId } from "./uuidUtils.js";

export const quickReactions = [
  ["👍", "Thumbs up"],
  ["👎", "Thumbs down"],
  ["❤️", "Heart"],
  ["😂", "Laugh"],
  ["😮", "Surprised"],
  ["😢", "Sad"],
  ["🔥", "Fire"],
  ["💔", "Broken heart"],
  ["😡", "Angry"],
  ["🖕", "Middle finger"],
  ["🍌", "Banana"],
  ["😘", "Kiss"],
  ["👀", "Eyes"],
  ["🧑‍💻", "Developer"],
];

export function applyMessageReactions(messages, messageId, reactions) {
  return messages.map((message) =>
    resolveServerMessageId(message) === messageId ? { ...message, reactions } : message,
  );
}

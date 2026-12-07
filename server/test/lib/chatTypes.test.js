import { describe, expect, test } from "vitest";
import {
  SECRET_CHAT_TYPE,
  isSecretChat,
  isSecretChatType,
} from "../../lib/chatTypes.js";

describe("secret chat type helpers", () => {
  test("recognizes the secret DM type", () => {
    expect(isSecretChatType("secret_dm")).toBe(true);
    expect(isSecretChatType(SECRET_CHAT_TYPE)).toBe(true);
  });

  test("rejects non-secret types", () => {
    expect(isSecretChatType("dm")).toBe(false);
    expect(isSecretChatType("group")).toBe(false);
    expect(isSecretChatType(undefined)).toBe(false);
  });

  test("recognizes secret chat objects", () => {
    expect(isSecretChat({ type: "secret_dm" })).toBe(true);
    expect(isSecretChat(null)).toBe(false);
  });
});

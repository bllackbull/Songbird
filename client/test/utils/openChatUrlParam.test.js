import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
import {
  OPEN_CHAT_ID_KEY,
  consumeOpenChatUrlParam,
} from "../../src/utils/chatPageConstants.js";

const CHAT_ID = "c0c0c0c0-d1d1-4e2e-af3f-060606060606";

describe("consumeOpenChatUrlParam", () => {
  let store;
  let replaceState;

  function stubWindow(search) {
    replaceState = vi.fn();
    vi.stubGlobal("window", {
      location: {
        search,
        href: `https://songbird.example/chat${search}`,
      },
      sessionStorage: {
        getItem: (key) => store[key] ?? null,
        setItem: (key, val) => {
          store[key] = String(val);
        },
        removeItem: (key) => {
          delete store[key];
        },
      },
      history: { replaceState },
    });
  }

  beforeEach(() => {
    store = {};
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("stashes a valid ?chat= id for ChatPage and strips the param", () => {
    stubWindow(`?chat=${CHAT_ID}`);

    expect(consumeOpenChatUrlParam()).toBe(CHAT_ID);
    expect(store[OPEN_CHAT_ID_KEY]).toBe(CHAT_ID);
    expect(replaceState).toHaveBeenCalledWith({}, "", "/chat");
  });

  test("ignores a missing or non-uuid ?chat= value", () => {
    stubWindow("?chat=not-a-uuid");
    expect(consumeOpenChatUrlParam()).toBeNull();
    expect(store[OPEN_CHAT_ID_KEY]).toBeUndefined();
    expect(replaceState).not.toHaveBeenCalled();

    stubWindow("");
    expect(consumeOpenChatUrlParam()).toBeNull();
    expect(store[OPEN_CHAT_ID_KEY]).toBeUndefined();
  });
});

import { afterEach, beforeAll, afterAll, describe, test, expect, vi } from "vitest";
import { render, cleanup } from "vitest-browser-react";
import { page } from "vitest/browser";
import { MessageFiles } from "../../../src/components/chat/media/MessageFiles.jsx";
import { encryptSecretFile } from "../../../src/crypto/secretChat.js";

// ─── Minimal prop factory ─────────────────────────────────────────────────────

// MessageFiles needs several cache-related props to avoid crashes.
// These stubs satisfy every required callback without doing real work.
const BASE_PROPS = {
  isDesktop: true,
  loadedMediaThumbs: new Set(),
  setLoadedMediaThumbs: vi.fn(),
  mediaAspectByKey: {},
  setMediaAspectByKey: vi.fn(),
  videoPosterByUrl: {},
  setVideoPosterByUrl: vi.fn(),
  videoPosterCacheKey: "test-poster-cache",
  mediaThumbCacheKey: "test-thumb-cache",
  mediaCacheVersion: 1,
  openFocusMedia: vi.fn(),
  onMessageMediaLoaded: vi.fn(),
  handleVideoThumbLoadedMetadata: vi.fn(),
  // Default render type resolution — tests override this where needed
  getFileRenderType: (file) => {
    const mime = String(file?.mimeType || "").toLowerCase();
    if (mime.startsWith("image/")) return "image";
    if (mime.startsWith("video/")) return "video";
    if (mime.startsWith("audio/")) return "audio";
    return "document";
  },
};

// Minimal 1×1 transparent GIF — guaranteed to load without 404
const VALID_IMG =
  "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";

// 1-frame 16×16 black mp4 (ffmpeg lavfi) — real bytes so the inline <video>
// does not hit its decode-error fallback before the click assertion runs.
const TINY_MP4 = Uint8Array.from(
  atob(
    "AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAAIZnJlZQAAABltZGF0AAAADWWIhAAV//7Up5ljnkcAAAMVbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAA+gAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAj90cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAA+gAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAABAAAAAQAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAPoAAAAAAABAAAAAAG3bWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAABAAAAAQABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABYm1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAASJzdGJsAAAAvnN0c2QAAAAAAAAAAQAAAK5hdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAABAAEABIAAAASAAAAAAAAAABFUxhdmM2MC4zMS4xMDIgbGlieDI2NAAAAAAAAAAAAAAAGP//AAAANGF2Y0MBZAAK/+EAF2dkAAqs2V7ARAAAAwAEAAADAAg8SJZYAQAGaOvgTSyL/fj4AAAAABBwYXNwAAAAAQAAAAEAAAAUYnRydAAAAAAAAACIAAAAiAAAABhzdHRzAAAAAAAAAAEAAAABAABAAAAAABxzdHNjAAAAAAAAAAEAAAABAAAAAQAAAAEAAAAUc3RzegAAAAAAAAARAAAAAQAAABRzdGNvAAAAAAAAAAEAAAAwAAAAYnVkdGEAAABabWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAbWRpcmFwcGwAAAAAAAAAAAAAAAAtaWxzdAAAACWpdG9vAAAAHWRhdGEAAAABAAAAAExhdmY2MC4xNi4xMDA=",
  ),
  (c) => c.charCodeAt(0),
);

function makeFile(overrides = {}) {
  return {
    id: "file-1",
    name: "test-file.pdf",
    mimeType: "application/pdf",
    sizeBytes: 1024 * 50,
    url: "/api/uploads/messages/test-file.pdf",
    ...overrides,
  };
}

// Stub window.fetch at the seam apiFetch resolves: the test serves ciphertext
// for the file's server URL and asserts the authenticated request shape.
const secretFetchState = { responder: null };
const realFetch = globalThis.fetch;

async function stubbedFetch(url, options) {
  if (String(url).startsWith("blob:")) return realFetch(url, options);
  const responder = secretFetchState.responder;
  if (responder) return responder(String(url), options);
  return realFetch(url, options);
}

beforeAll(() => {
  vi.stubGlobal("fetch", stubbedFetch);
});
afterAll(() => {
  vi.unstubAllGlobals();
});
afterEach(() => {
  secretFetchState.responder = null;
});

// ─── Empty / null ─────────────────────────────────────────────────────────────

describe("MessageFiles — empty state", () => {
  test("renders nothing when files array is empty", async () => {
    render(<MessageFiles {...BASE_PROPS} files={[]} />);
    // null is returned — nothing in the DOM
    await expect.element(page.getByRole("link")).not.toBeInTheDocument();
    await expect.element(page.getByRole("button")).not.toBeInTheDocument();
  });
});

// ─── Document chip ────────────────────────────────────────────────────────────

describe("MessageFiles — document chip", () => {
  test("renders a download link for a document with a URL", async () => {
    render(
      <MessageFiles
        {...BASE_PROPS}
        files={[
          makeFile({
            name: "report.pdf",
            url: "/api/uploads/messages/report.pdf",
          }),
        ]}
      />,
    );
    const link = page.getByRole("link");
    await expect.element(link).toBeInTheDocument();
    await expect
      .element(link)
      .toHaveAttribute("href", "/api/uploads/messages/report.pdf");
    await expect.element(link).toHaveAttribute("download");
  });

  test("shows the base filename on the chip", async () => {
    render(
      <MessageFiles
        {...BASE_PROPS}
        // Use a short enough name that it won't be truncated (≤14 chars)
        files={[makeFile({ name: "report.pdf" })]}
      />,
    );
    await expect.element(page.getByText("report")).toBeInTheDocument();
  });

  test("shows the file extension separately", async () => {
    render(
      <MessageFiles
        {...BASE_PROPS}
        files={[makeFile({ name: "notes.docx" })]}
      />,
    );
    await expect.element(page.getByText(".docx")).toBeInTheDocument();
  });

  test("shows the human-readable file size", async () => {
    render(
      <MessageFiles
        {...BASE_PROPS}
        files={[makeFile({ sizeBytes: 1024 * 512 })]}
      />,
    );
    await expect.element(page.getByText("512 KB")).toBeInTheDocument();
  });

  test("shows MB for larger files", async () => {
    render(
      <MessageFiles
        {...BASE_PROPS}
        files={[makeFile({ sizeBytes: 1024 * 1024 * 2.5 })]}
      />,
    );
    await expect.element(page.getByText("2.50 MB")).toBeInTheDocument();
  });

  test("renders a non-link div when url is absent (pending upload)", async () => {
    render(<MessageFiles {...BASE_PROPS} files={[makeFile({ url: null })]} />);
    // No link — just a static chip
    await expect.element(page.getByRole("link")).not.toBeInTheDocument();
    await expect.element(page.getByText("test-file")).toBeInTheDocument();
  });

  test("truncates very long base filenames", async () => {
    const longName = "a".repeat(30) + ".pdf";
    render(
      <MessageFiles {...BASE_PROPS} files={[makeFile({ name: longName })]} />,
    );
    // Extension should still show
    await expect.element(page.getByText(".pdf")).toBeInTheDocument();
    // Truncated base (first 14 chars + '...')
    await expect
      .element(page.getByText("aaaaaaaaaaaaaa..."))
      .toBeInTheDocument();
  });

  test("renders multiple document chips", async () => {
    render(
      <MessageFiles
        {...BASE_PROPS}
        files={[
          makeFile({ id: "f1", name: "doc1.pdf" }),
          makeFile({
            id: "f2",
            name: "doc2.txt",
            url: "/api/uploads/messages/doc2.txt",
          }),
        ]}
      />,
    );
    await expect.element(page.getByText("doc1")).toBeInTheDocument();
    await expect.element(page.getByText("doc2")).toBeInTheDocument();
  });
});

// ─── Image rendering ──────────────────────────────────────────────────────────

describe("MessageFiles — image", () => {
  test("renders an image button that calls openFocusMedia on click", async () => {
    const openFocusMedia = vi.fn();
    render(
      <MessageFiles
        {...BASE_PROPS}
        openFocusMedia={openFocusMedia}
        loadedMediaThumbs={new Set(["thumb-file-1"])}
        files={[
          makeFile({
            id: "file-1",
            name: "photo.jpg",
            mimeType: "image/jpeg",
            url: VALID_IMG,
          }),
        ]}
      />,
    );
    const btn = page.getByRole("button");
    await expect.element(btn).toBeInTheDocument();
    await btn.click();
    expect(openFocusMedia).toHaveBeenCalledWith(
      expect.objectContaining({ type: "image", url: VALID_IMG }),
    );
  });

  test("renders an img element with the correct src", async () => {
    render(
      <MessageFiles
        {...BASE_PROPS}
        loadedMediaThumbs={new Set(["thumb-file-1"])}
        files={[
          makeFile({
            id: "file-1",
            name: "photo.jpg",
            mimeType: "image/jpeg",
            url: VALID_IMG,
          }),
        ]}
      />,
    );
    const img = page.getByRole("img");
    await expect.element(img).toBeInTheDocument();
    await expect.element(img).toHaveAttribute("src", VALID_IMG);
  });
});

// ─── Video rendering ──────────────────────────────────────────────────────────

describe("MessageFiles — video", () => {
  test("renders a video button with an accessible name containing the filename", async () => {
    render(
      <MessageFiles
        {...BASE_PROPS}
        loadedMediaThumbs={new Set(["thumb-file-1"])}
        files={[
          makeFile({
            id: "file-1",
            name: "clip.mp4",
            mimeType: "video/mp4",
            url: "/api/uploads/messages/clip.mp4",
          }),
        ]}
      />,
    );
    const btn = page.getByRole("button", { name: /open video/i });
    await expect.element(btn).toBeInTheDocument();
  });

  test("calls openFocusMedia with type=video on click", async () => {
    const openFocusMedia = vi.fn();
    render(
      <MessageFiles
        {...BASE_PROPS}
        openFocusMedia={openFocusMedia}
        loadedMediaThumbs={new Set(["thumb-file-1"])}
        files={[
          makeFile({
            id: "file-1",
            name: "clip.mp4",
            mimeType: "video/mp4",
            url: "/api/uploads/messages/clip.mp4",
          }),
        ]}
      />,
    );
    await page.getByRole("button", { name: /open video/i }).click();
    expect(openFocusMedia).toHaveBeenCalledWith(
      expect.objectContaining({ type: "video" }),
    );
  });

  test("renders a processing placeholder for a video still being transcoded", async () => {
    render(
      <MessageFiles
        {...BASE_PROPS}
        files={[
          makeFile({
            id: "file-1",
            name: "big.mp4",
            mimeType: "video/mp4",
            url: "/api/uploads/messages/big.mp4",
            processing: true,
          }),
        ]}
      />,
    );
    // Processing videos show no clickable button — just a placeholder div
    await expect
      .element(page.getByRole("button", { name: /open video/i }))
      .not.toBeInTheDocument();
  });
});

// ─── Voice message chip ───────────────────────────────────────────────────────

describe("MessageFiles — voice message", () => {
  test("renders a play/pause button for a voice message", async () => {
    render(
      <MessageFiles
        {...BASE_PROPS}
        files={[
          makeFile({
            id: "voice-1",
            name: "voice.webm",
            mimeType: "audio/webm",
            url: null, // no server URL — play will be disabled
            durationSeconds: 12,
          }),
        ]}
      />,
    );
    await expect
      .element(page.getByRole("button", { name: /play voice message/i }))
      .toBeInTheDocument();
  });

  test("play button is disabled when there is no server URL (pending)", async () => {
    render(
      <MessageFiles
        {...BASE_PROPS}
        files={[
          makeFile({
            id: "voice-1",
            name: "voice.webm",
            mimeType: "audio/webm",
            url: null,
            durationSeconds: 5,
          }),
        ]}
      />,
    );
    const btn = page.getByRole("button", { name: /play voice message/i });
    await expect.element(btn).toBeDisabled();
  });

  test("shows 'Processing...' when there is no server URL", async () => {
    render(
      <MessageFiles
        {...BASE_PROPS}
        files={[
          makeFile({
            id: "voice-1",
            mimeType: "audio/webm",
            url: null,
            durationSeconds: 8,
          }),
        ]}
      />,
    );
    await expect.element(page.getByText("Processing...")).toBeInTheDocument();
  });

  test("shows formatted duration when a server URL is present", async () => {
    render(
      <MessageFiles
        {...BASE_PROPS}
        files={[
          makeFile({
            id: "voice-1",
            mimeType: "audio/webm",
            url: "/api/uploads/messages/voice.webm",
            durationSeconds: 75, // 1:15
          }),
        ]}
      />,
    );
    await expect.element(page.getByText("1:15")).toBeInTheDocument();
  });

  test("shows 0:00 when durationSeconds is zero", async () => {
    render(
      <MessageFiles
        {...BASE_PROPS}
        files={[
          makeFile({
            id: "voice-1",
            mimeType: "audio/webm",
            url: "/api/uploads/messages/voice.webm",
            durationSeconds: 0,
          }),
        ]}
      />,
    );
    await expect.element(page.getByText("0:00")).toBeInTheDocument();
  });
});

// ─── Mixed file types ─────────────────────────────────────────────────────────

describe("MessageFiles — mixed types in one message", () => {
  test("renders both an image button and a document link", async () => {
    render(
      <MessageFiles
        {...BASE_PROPS}
        loadedMediaThumbs={new Set(["thumb-file-img"])}
        files={[
          makeFile({
            id: "file-img",
            name: "photo.jpg",
            mimeType: "image/jpeg",
            url: VALID_IMG,
          }),
          makeFile({
            id: "file-doc",
            name: "notes.pdf",
            mimeType: "application/pdf",
            url: "/api/uploads/messages/notes.pdf",
          }),
        ]}
      />,
    );
    await expect.element(page.getByRole("button")).toBeInTheDocument();
    await expect.element(page.getByRole("link")).toBeInTheDocument();
  });
});

// ─── Secret files (E2EE) ─────────────────────────────────────────────────────

// Encrypts known bytes and serves the ciphertext through the stubbed fetch,
// returning the merged manifest-style file object the component consumes.
async function makeEncryptedSecretFixture({
  bytes,
  mimeType,
  name,
  overrides = {},
}) {
  const { ciphertext, keyB64, fileNonceB64, chunkSize } =
    await encryptSecretFile(new Blob([bytes]), { chunkSize: 1024 });
  const cipherBytes = new Uint8Array(await ciphertext.arrayBuffer());
  secretFetchState.responder = (url, options) => {
    expect(options?.credentials).toBe("include");
    expect(String(url)).toBe("/api/uploads/file/42");
    return Promise.resolve(
      new Response(cipherBytes, {
        status: 200,
        headers: { "Content-Type": "application/octet-stream" },
      }),
    );
  };
  return makeFile({
    name,
    mimeType,
    url: "/api/uploads/file/42",
    _secretFile: { keyB64, fileNonceB64, chunkSize },
    ...overrides,
  });
}

describe("MessageFiles — secret files (E2EE)", () => {
  test("image secret file renders an img whose src is a blob: URL with decrypted bytes", async () => {
    const plaintext = new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4]);
    const file = await makeEncryptedSecretFixture({
      bytes: plaintext,
      mimeType: "image/png",
      name: "snapshot.png",
    });
    render(
      <MessageFiles
        {...BASE_PROPS}
        loadedMediaThumbs={new Set(["thumb-file-1"])}
        files={[file]}
      />,
    );
    const img = page.getByRole("img");
    await expect.element(img).toBeInTheDocument();
    const src = await img.element().getAttribute("src");
    expect(src).toMatch(/^blob:/);
    expect(String(file.url).startsWith("blob:")).toBe(false);
    const blob = await fetch(src).then((res) => res.blob());
    expect(blob.type).toBe("image/png");
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(plaintext);
  });

  test("secret image never hands the server URL to the img element", async () => {
    const file = await makeEncryptedSecretFixture({
      bytes: new Uint8Array([1, 2, 3, 4]),
      mimeType: "image/png",
      name: "snap.png",
    });
    render(
      <MessageFiles
        {...BASE_PROPS}
        loadedMediaThumbs={new Set(["thumb-file-1"])}
        files={[file]}
      />,
    );
    const img = page.getByRole("img");
    await expect.element(img).toBeInTheDocument();
    const src = await img.element().getAttribute("src");
    expect(src.startsWith("blob:")).toBe(true);
  });

  test("document secret file downloads decrypted bytes with the manifest filename", async () => {
    const plaintext = new Uint8Array([9, 8, 7, 6, 5, 4]);
    const file = await makeEncryptedSecretFixture({
      bytes: plaintext,
      mimeType: "application/pdf",
      name: "secret-report.pdf",
    });
    let savedBlob = null;
    const saveMediaSpy = vi.spyOn(URL, "createObjectURL");
    saveMediaSpy.mockImplementation((blob) => {
      savedBlob = blob;
      return `blob:mock-${Date.now()}-${Math.random()}`;
    });
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});
    try {
      render(
        <MessageFiles
          {...BASE_PROPS}
          files={[file]}
        />,
      );
      const chip = page.getByRole("button", {
        name: /download secret-report\.pdf/i,
      });
      await expect.element(chip).toBeInTheDocument();
      // Matches the normal document chip: file icon at rest, download on hover.
      const svgs = chip.element().querySelectorAll("svg");
      expect(svgs.length).toBe(2);
      expect(svgs[0].getAttribute("class")).toContain("group-hover:opacity-0");
      expect(svgs[1].getAttribute("class")).toContain("group-hover:opacity-100");
      await expect.element(page.getByText("Decrypting...")).not.toBeInTheDocument();
      await chip.click();
      await vi.waitFor(() => {
        expect(savedBlob).not.toBeNull();
      });
      expect(savedBlob.type).toBe("application/pdf");
      expect(new Uint8Array(await savedBlob.arrayBuffer())).toEqual(plaintext);
    } finally {
      saveMediaSpy.mockRestore();
      anchorClickSpy.mockRestore();
    }
  });

  test("unplayable video secret file shows the download affordance, not a video element", async () => {
    const file = await makeEncryptedSecretFixture({
      bytes: new Uint8Array([1, 2, 3, 4, 5]),
      mimeType: "video/x-matroska",
      name: "clip.mkv",
    });
    render(
      <MessageFiles
        {...BASE_PROPS}
        files={[file]}
      />,
    );
    // After decrypt the object URL exists — but the codec is unplayable, so
    // the preview area shows a download chip instead of <video>.
    await expect
      .element(page.getByRole("button", { name: /download/i }))
      .toBeInTheDocument();
    await expect.element(page.getByRole("video")).not.toBeInTheDocument();
  });

  test("triggering the unplayable-video download saves decrypted bytes with .mkv name", async () => {
    const plaintext = new Uint8Array([11, 22, 33, 44]);
    const file = await makeEncryptedSecretFixture({
      bytes: plaintext,
      mimeType: "video/x-matroska",
      name: "clip.mkv",
    });
    let savedBlob = null;
    const saveMediaSpy = vi.spyOn(URL, "createObjectURL");
    saveMediaSpy.mockImplementation((blob) => {
      savedBlob = blob;
      return `blob:mock-${Math.random()}`;
    });
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});
    try {
      render(
        <MessageFiles
          {...BASE_PROPS}
          files={[file]}
        />,
      );
      const btn = page.getByRole("button", { name: /download/i });
      // The loading chip has the same label but no onClick until decrypt
      // finishes; clicking it early (slow in Firefox) saves nothing.
      await expect.element(page.getByText("Decrypting...")).not.toBeInTheDocument();
      await btn.click();
      await vi.waitFor(() => {
        expect(savedBlob).not.toBeNull();
      });
      expect(savedBlob.type).toBe("video/x-matroska");
      expect(new Uint8Array(await savedBlob.arrayBuffer())).toEqual(plaintext);
    } finally {
      saveMediaSpy.mockRestore();
      anchorClickSpy.mockRestore();
    }
  });

  test("file without _secretFile descriptor renders unavailable and performs no fetch", async () => {
    const fetchSpy = vi.fn(() => Promise.resolve(new Response("", { status: 200 })));
    secretFetchState.responder = fetchSpy;
    render(
      <MessageFiles
        {...BASE_PROPS}
        isSecretChat
        files={[makeFile({ name: "opaque.bin", mimeType: "application/octet-stream" })]}
      />,
    );
    // Server row is opaque: no usable preview, and nothing is fetched/decrypted.
    await expect
      .element(page.getByText("Media unavailable"))
      .toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("secret voice file renders the existing voice chip playing the decrypted blob", async () => {
    const file = await makeEncryptedSecretFixture({
      bytes: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
      mimeType: "audio/webm",
      name: "voice-note.webm",
      overrides: { durationSeconds: 75, kind: "voice" },
    });
    render(
      <MessageFiles
        {...BASE_PROPS}
        files={[file]}
      />,
    );
    const play = page.getByRole("button", { name: /play voice message/i });
    await expect.element(play).toBeInTheDocument();
    await expect.element(play).not.toBeDisabled();
    // Duration comes from the merged manifest fields.
    await expect.element(page.getByText("1:15")).toBeInTheDocument();
    // Waveform bars render (fallback peaks pre-decode).
    await expect
      .element(page.getByRole("button", { name: /pause voice message/i }).first())
      .not.toBeInTheDocument();
  });

  test("media secret image opens the focused media view with the decrypted blob URL", async () => {
    const file = await makeEncryptedSecretFixture({
      bytes: new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4]),
      mimeType: "image/png",
      name: "photo.png",
      overrides: { kind: "media" },
    });
    const openFocusMedia = vi.fn();
    render(
      <MessageFiles
        {...BASE_PROPS}
        openFocusMedia={openFocusMedia}
        files={[file]}
      />,
    );
    const img = page.getByRole("img");
    await expect.element(img).toBeInTheDocument();
    // No gap between the image and its frame: the button wrapper must not
    // add padding/strut space and the img must fill the wrapper width.
    const btnEl = page.getByRole("button").element();
    expect(btnEl.className).toContain("p-0");
    expect(btnEl.className).toContain("leading-none");
    expect(img.element().className).toContain("w-full");
    await img.click();
    expect(openFocusMedia).toHaveBeenCalledTimes(1);
    const arg = openFocusMedia.mock.calls[0][0];
    expect(arg.type).toBe("image");
    expect(arg.url).toMatch(/^blob:/);
    expect(arg.downloadUrl).toBe(arg.url);
    expect(arg.name).toBe("photo.png");
  });

  test("media secret video opens the focused media view with the decrypted blob URL", async () => {
    const file = await makeEncryptedSecretFixture({
      bytes: TINY_MP4,
      mimeType: "video/mp4",
      name: "clip.mp4",
      overrides: { kind: "media" },
    });
    const openFocusMedia = vi.fn();
    render(
      <MessageFiles
        {...BASE_PROPS}
        openFocusMedia={openFocusMedia}
        files={[file]}
      />,
    );
    const btn = page.getByRole("button", { name: /open video/i });
    await expect.element(btn).toBeInTheDocument();
    await btn.click();
    expect(openFocusMedia).toHaveBeenCalledTimes(1);
    const arg = openFocusMedia.mock.calls[0][0];
    expect(arg.type).toBe("video");
    expect(arg.url).toMatch(/^blob:/);
    expect(arg.name).toBe("clip.mp4");
  });

  test("document secret image shows a download chip, not an inline image", async () => {
    const file = await makeEncryptedSecretFixture({
      bytes: new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4]),
      mimeType: "image/png",
      name: "scan.png",
      overrides: { kind: "document" },
    });
    render(<MessageFiles {...BASE_PROPS} files={[file]} />);
    // Wait out the decrypting state so the assertion runs on the final render.
    await expect.element(page.getByText("Decrypting...")).toBeInTheDocument();
    await expect.element(page.getByText("Decrypting...")).not.toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: /download scan\.png/i }))
      .toBeInTheDocument();
    await expect.element(page.getByRole("img")).not.toBeInTheDocument();
  });

  test("decrypts once per mount and revokes the object URL on unmount", async () => {
    let fetchCount = 0;
    const file = await makeEncryptedSecretFixture({
      bytes: new Uint8Array([5, 4, 3, 2, 1]),
      mimeType: "image/png",
      name: "once.png",
      overrides: {},
    });
    // Count ciphertext fetches on top of the fixture's responder.
    const innerResponder = secretFetchState.responder;
    secretFetchState.responder = (url, options) => {
      fetchCount += 1;
      return innerResponder(url, options);
    };
    const revokeSpy = vi.fn();
    const realRevoke = URL.revokeObjectURL;
    URL.revokeObjectURL = revokeSpy;
    try {
      render(
        <MessageFiles
          {...BASE_PROPS}
          loadedMediaThumbs={new Set(["thumb-file-1"])}
          files={[file]}
        />,
      );
      const img = page.getByRole("img");
      await expect.element(img).toBeInTheDocument();
      const src = await img.element().getAttribute("src");
      expect(src.startsWith("blob:")).toBe(true);
      expect(fetchCount).toBe(1);
      // A second mount (fresh component, same file) reuses the cache: no
      // second ciphertext fetch.
      render(
        <MessageFiles
          {...BASE_PROPS}
          loadedMediaThumbs={new Set(["thumb-file-1"])}
          files={[file]}
        />,
      );
      await expect.element(page.getByRole("img")).toBeInTheDocument();
      expect(fetchCount).toBe(1);
      // Unmount revokes the minted object URL.
      await cleanup();
      expect(revokeSpy).toHaveBeenCalledWith(src);
    } finally {
      URL.revokeObjectURL = realRevoke;
    }
  });
});

import { apiFetch } from "../api/chatApi.js";

export const CLIPBOARD_COPY_EVENT = "songbird:clipboard-copy";

const dispatchCopyEvent = (text, message = "Copied") => {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(
      new CustomEvent(CLIPBOARD_COPY_EVENT, {
        detail: { text: String(text || ""), message },
      }),
    );
  } catch {
    // Ignore event dispatch issues.
  }
};

export async function copyTextToClipboard(value, options = {}) {
  const text = String(value ?? "");
  const shouldNotify = options?.notify !== false;
  if (!text) return false;

  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      if (shouldNotify) dispatchCopyEvent(text);
      return true;
    }
  } catch {
    // Fall through to the legacy copy path.
  }

  try {
    const el = document.createElement("textarea");
    el.value = text;
    el.setAttribute("readonly", "");
    el.style.position = "absolute";
    el.style.left = "-9999px";
    document.body.appendChild(el);
    el.select();
    const copied = document.execCommand("copy");
    document.body.removeChild(el);
    if (copied && shouldNotify) {
      dispatchCopyEvent(text);
    }
    return copied;
  } catch {
    return false;
  }
}

const imageAsPng = async (image) => {
  if (new URL(image.src, window.location.href).origin !== window.location.origin) {
    // A cross-origin preview loaded without CORS would taint the canvas.
    const original = image;
    image = new Image();
    image.crossOrigin = "anonymous";
    image.src = original.currentSrc || original.src;
  }
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  canvas.getContext("2d").drawImage(image, 0, 0);
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("Image conversion failed."));
    }, "image/png");
  });
};

const videoBlob = async (url, type) => {
  const sameOrigin = new URL(url, window.location.href).origin === window.location.origin;
  const response = await apiFetch(url, { credentials: sameOrigin ? "include" : "omit" });
  if (!response.ok) throw new Error("Unable to load video.");
  const blob = await response.blob();
  return blob.slice(0, blob.size, type);
};

export async function copyMediaToClipboard(media) {
  try {
    // Start the write during the menu click so browsers retain user activation.
    const item = media.image
      ? new ClipboardItem({ "image/png": imageAsPng(media.image) })
      : new ClipboardItem({ [`web ${media.type}`]: videoBlob(media.url, media.type) });
    await navigator.clipboard.write([item]);
    dispatchCopyEvent("", media.image ? "Image copied" : "Video copied");
    return true;
  } catch {
    dispatchCopyEvent("", "Copy failed. Try Save instead.");
    return false;
  }
}

export async function readClipboardMedia() {
  const items = await navigator.clipboard.read();
  const files = [];
  for (const item of items) {
    // Browsers can expose several encodings of the same clipboard item.
    const format = item.types.find((type) => /^web video\//.test(type)) ||
      item.types.find((type) => /^(image|video)\//.test(type));
    if (!format) continue;
    const blob = await item.getType(format);
    const type = format.replace(/^web /, "");
    const subtype = type.split("/")[1].split("+")[0];
    const extension = { jpeg: "jpg", quicktime: "mov" }[subtype] || subtype;
    files.push(new File([blob], `paste-${files.length + 1}.${extension}`, { type }));
  }
  return files;
}

# 🔐 Secret Chats

Songbird supports optional 1-on-1 end-to-end encrypted **Secret Chats** modeled after Telegram Secret Chats. Encryption keys live only on the two participating devices, while the server stores and relays opaque ciphertext it cannot read.

## Architecture Overview

Secret chats use a dedicated `secret_dm` chat type with client-side encryption built entirely on the browser's native **Web Crypto API** (zero external cryptographic dependencies):

1. **Key Agreement & Derivation:**
   - Ephemeral **ECDH P-256** keypairs generated per device as non-extractable `CryptoKey` objects stored in browser IndexedDB.
   - Shared AES-256-GCM keys derived via **HKDF-SHA256** per epoch.
2. **Wire Envelope (`sb-sec-v1`):**
   - Messages are encrypted client-side into a packed binary envelope (`sb-sec-v1:<base64>`): 1-byte version, 8-byte big-endian sequence number, 12-byte random IV, and AES-GCM ciphertext/tag.
   - The 21-byte header is authenticated as AEAD `additionalData` so sequence numbers and versions cannot be tampered with in transit.
3. **Server Storage Bypass:**
   - The server skips `STORAGE_ENCRYPTION_KEY` at-rest encryption for secret-chat message rows and stores the client ciphertext unchanged.
4. **Epoch Re-keying:**
   - Sessions automatically rotate to a new epoch key every **100 messages** or **7 days** per epoch.
   - Prior epoch keys are retained locally so existing message history stays readable while future messages use the new key.

## Starting & Using a Secret Chat

1. **Initiate:** Open a user's 1-on-1 profile modal and click **Secret chat**. Your browser generates an ephemeral keypair and sends only the public key to the server.
2. **Pending State:** Until the recipient accepts, the initiator sees **"Waiting for the other end…"** in the chat footer and cannot send messages.
3. **Accept:** The recipient sees an **Accept** button in the chat footer (there is no Decline button; deleting the chat removes it). Accepting generates the recipient's keypair, derives the shared epoch-0 key, and activates the chat for both sides.
4. **Active Chat:** Once active, the message composer appears and an empty timeline displays **"End to End Encrypted"**.
5. **Key Verification:** Open the chat profile modal to view the deterministic 32-character hex **key picture** derived from the initial epoch-0 handshake public keys. Compare it out of band with your peer to verify there is no server substitution.
6. **Destroying a Secret Chat:** Deleting a secret chat destroys it for **both sides** on the server and wipes the local keys from IndexedDB.

## Privacy, Previews & Restrictions

- **Device-bound (no multi-device sync):** Secret chats belong strictly to the browser profile where they were created or accepted. Clearing browser site data permanently loses access to those chats on that device. Logging out also wipes this device's local secret-chat keys and marks those chats discarded on the server, so logging back in does not restore access and neither side can send new messages; the peer's history stays readable until a member deletes the chat, which removes the stale server chat and its messages. On devices without the local keys, the secret chat is not shown at all.
- **Notifications & Caches:** Desktop notifications use the sender's nickname/username as the title and always show a generic `"New message"` body, regardless of message-preview settings. Sidebar previews display `"Encrypted message"` and never reveal plaintext. Decrypted text and files are cached only in this device's IndexedDB (keyed by chat/message and validated against the ciphertext envelope) so reopening a chat does not re-decrypt; the cache is wiped on logout, chat destroy, and message deletion, and the server still holds only ciphertext, from which history can always be re-decrypted. Internal control envelopes (such as re-key announcements) are never rendered as chat messages. Note this is epoch rotation, not Telegram-style forward secrecy: prior epoch keys are retained locally (see above), so device-key compromise can still open server-held history.
- **Metadata & Scope:** The server still observes metadata (participants, timestamps, and message sizes). End-to-end encryption for voice/video calls and post-quantum key exchange are not part of protocol v1.

## File Sharing (End-to-End Encrypted)

Active secret chats support sending and receiving files — photos, videos, voice notes, and documents — with the same guarantee text messages already have: the server, object storage, and the media worker never see file contents or real file metadata.

### How It Works

1. **Per-File Key:** Each file gets a fresh random 256-bit AES-256-GCM key, unrelated to the chat/epoch key.
2. **Client-Side Chunk Encryption:** Before upload, the file is split into fixed 1 MiB chunks in the browser; each chunk is AES-GCM encrypted with a fresh 12-byte IV (chunk framing: `IV(12) ‖ ciphertext+tag(16)`). Chunk authentication data binds the chunk index and a per-file random nonce, so chunks cannot be reordered, duplicated, or truncated undetected.
3. **Opaque Upload:** Only the ciphertext is uploaded through the existing transports (presigned object-storage PUT, or the local multipart fallback). Server file rows are forced neutral: name `encrypted.bin`, content type `application/octet-stream`, no dimensions/duration/waveform, and object keys carry no original extension.
4. **Encrypted Manifest:** The real filename, MIME type, dimensions, duration, voice waveform, and the per-file key travel inside the already-encrypted message manifest (`type: "file"`, encrypted with the current epoch key via the normal `sb-sec-v1` path — it consumes one sequence number and inherits replay protection and epoch-key retention).
5. **Local Decryption:** The recipient decrypts the manifest, fetches the ciphertext through the authenticated download path, decrypts it in the browser, and only then gets a playable or downloadable file with its real name and MIME type.

The server never learns file contents, real filenames, MIME types, or dimensions. It also performs **no processing** of secret files: no video probe or transcode, no thumbnails, no media-worker dispatch, and no server-side at-rest encryption layer.

### Preview, Download & Limitations

- **Playable formats** (MP4/H.264 video, common image, audio, and document types) preview inline after local decryption.
- **Unplayable formats** (e.g. MKV/AVI containers or codecs the browser cannot decode) show the existing download affordance and are downloaded after decryption. There is **no server-side transcoding or thumbnailing** for secret files — a video needing MP4 conversion is sent as-is.
- **Voice notes** render and play with the waveform player after decryption.
- Secret files **cannot be edited or forwarded** (rejected by the server, unchanged), and secret-chat messages still cannot be edited. Deleting files and messages works as elsewhere in secret chats (for everyone only).
- **Limits:** the existing per-file (`FILE_UPLOAD_MAX_SIZE_MB`) and per-message (`FILE_UPLOAD_MAX_TOTAL_SIZE_MB`) caps apply to the **encrypted** payload (per-chunk IV + GCM tag overhead counts against them); captions follow the existing `MESSAGE_MAX_CHARS` limit; the encrypted manifest envelope itself has a raised server cap of 65,536 characters.
- **Accepted metadata leakage** (same model as Telegram): ciphertext size, upload/download timing, file↔message association, and uploader identity remain visible to the server; integrity is enforced by GCM tags at decrypt time — tampered or truncated files fail loudly per file without affecting other files or the message text.

## Configuration

Secret chats work automatically in modern browsers with Web Crypto and IndexedDB support — no server configuration is required to use them.

To disable the feature, set `SECRET_CHAT=false` in the environment, or turn off **Secret chats** in the admin panel under **Secret Chats**. Disabling blocks *new* secret chats.

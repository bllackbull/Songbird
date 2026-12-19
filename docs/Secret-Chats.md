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
4. **Forward Secrecy (Epoch Re-keying):**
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
- **Text only:** File, media, and voice uploads, message editing, and forwarding are disabled in the UI and rejected by the server. Messages can be deleted from the chat context menu, but only for everyone (both sides) — delete-for-me does not exist in secret chats and is rejected by the server. Replies are allowed, but the quoted message is shown as "Encrypted Message" and is never decrypted in the reply chip.
- **Notifications & Caches:** Desktop notifications use the sender's nickname/username as the title and always show a generic `"New message"` body, regardless of message-preview settings. Sidebar previews display `"Encrypted message"` and never reveal plaintext. Decrypted plaintext is never written to the client message cache, and internal control envelopes (such as re-key announcements) are never rendered as chat messages.
- **Metadata & Scope:** The server still observes metadata (participants, timestamps, and message sizes). End-to-end encryption for voice/video calls and post-quantum key exchange are not part of protocol v1.

## Configuration

Secret chats require **no environment variables or server configuration** and work automatically in modern browsers with Web Crypto and IndexedDB support.

# Secret Chats

A secret chat is a private 1-to-1 conversation that only the two people in it can read. Messages are locked on your device before they are sent, and unlocked only on the other person's device. The server passes them along without being able to read them — like a sealed envelope it delivers but cannot open.

:::info Disabling secret chats

Secret chats are enabled by default. An administrator can disable them for the whole server in the [admin panel](./Admin-Panel.md), which blocks anyone from starting new secret chats.

:::

## Starting a secret chat

1. Open the other person's profile and click **Secret chat**.

2. Until they accept, you will see **"Waiting for the other end…"** and cannot send messages yet.

3. The other person accepts with the **Accept** button in the chat.

4. Once accepted, the chat is active for both of you and you can start messaging.

## Verifing end-to-end encryption

Open the chat's profile to see a short **encryption key** code. Compare it with the other person outside Songbird — for example, read it out loud on a call, or show each other in person. If the codes match, you are talking to each other. If they don't, stop and don't share anything sensitive.

## Files in secret chats

You can send photos, videos, voice notes, and documents in a secret chat, with the same privacy as messages: the file is locked on your device, and the server never sees its contents or its real name.

- Your browser previews and plays files it understands, right after unlocking them on your device. If it cannot play a format (for example some MKV videos), download the file instead.

- Videos are sent as they are — the server does not convert them to a more compatible format, so the other person needs a player that supports the original format.

- The usual upload size limits apply, and files cannot be forwarded.

## Good to know

- **Only on this device.** A secret chat lives only in the browser on this device; it does not appear on your other devices or phone. Clearing your browser's site data, or logging out, permanently removes your access to secret chats on this device — you would need to start a new one. Keep this device and browser profile to yourself: anyone who can use them could read the chats kept on them.

- **Deleting destroys it for both people.** Deleting a secret chat removes it for the other person too, along with its messages.

- **Nobody else sees the content.** Notifications only say "New message" and chat previews only say "Encrypted message" — never what the message actually says.

- **The server still sees basics.** It can see who you talked to, when, and roughly how large messages were — but not what they said or what files you sent.

- **Messages cannot be edited or forwarded.**

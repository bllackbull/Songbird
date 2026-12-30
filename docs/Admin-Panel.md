# Admin Panel

The Admin Panel provides a web-based interface for managing users, chats, runtime settings, and system operations. It's accessible to users with the **owner** or **admin** role.

## User Roles

- **Owner**: Full access to admin panel and all features
- **Admin**: Limited access to admin panel
- **User**: Regular user with no admin access

:::warning

Only one user with owner role can exist at a time.

:::

## Accessing the Admin Panel

There are two primary ways to grant an account **owner** or **admin** privileges:

### Option 1: CLI / Deployment Script (VPS & Shell Deployments)

1. Create or edit a user and give them the **owner** or **admin** role (prompted on fresh install, or later via the [Deployment Script](./Deployment-Script.md)):

  ```bash
  songbird-deploy
  # Navigate to "Manage Database" submenu
  # Select "Create user" or "Edit user"
  # Follow prompts and select either "owner" or "admin" role
  ```

  :::info You can also use [database commands](./Database-Commands.md) if you prefer:

   ```bash
   cd /opt/songbird/server
   # If you want to create a new user
   npm run db:user:create
   # Or if you want to promote a user
   npm run db:user:edit
   # Follow prompts and select either "owner" or "admin" role
   ```

  :::

2. Log in to your Songbird instance with the promoted account.

3. Click the **Admin Panel** button in the sidebar (accessible only by owner and admins).

### Option 2: Emergency Admin & Owner Claim (PaaS & Web UI)

For deployments on PaaS providers (such as Render, Railway, or Fly.io) or container platforms where terminal access is unavailable, authenticated users can claim privileges directly via the web UI:

1. Configure `ADMIN_API_TOKEN` in your environment variables (e.g., in your PaaS dashboard settings). If not set, Songbird auto-generates a token on first boot and saves it in `.env`.
2. Log in to your registered user account.
3. Open your browser and navigate directly to `/admin`.
4. Enter the `ADMIN_API_TOKEN` in the Emergency Admin Access prompt.
5. Click **Claim Privileges**.

:::info Privilege Promotion Rules

- **First Claim (Owner)**: If no user currently holds the **owner** role, the claiming user is promoted to **owner**.
- **Subsequent Claims (Admin)**: If an owner already exists, claiming privileges promotes the user to **admin**.

:::

:::warning HTTPS Required
Emergency Admin Claim requires a secure connection (HTTPS) or local loopback (`localhost`, `127.0.0.1`, or `::1`). Unencrypted HTTP connections on remote hosts will block the claim feature.
:::

:::danger Security Caution
Do not share `ADMIN_API_TOKEN` and keep it private. Anyone can access the admin panel by using this token.
:::

## Dashboard Tab

The Dashboard provides an overview of your Songbird instance:

- **Statistics**: Total users, chats, messages, and uploaded files
- **System Info**: Uptime, and environment
- **Storage**: Database and upload directory size

## Users Tab

Manage all users in your Songbird instance:

### Features

- **View All Users**: Paginated List with sorting and filtering
- **Create Users**: Create new accounts with username, nickname, password
- **Edit Users**: 
  - Update username, nickname, avatar
  - Reset password inline
  - Change user role (admin/user)
  - Ban/unban users
- **Delete Users**: Permanently remove user accounts
- **Search & Filter**: Searching and filtering across the entire users dataset

## Chats Tab

Manage DMs, groups, and channels:

### Features

- **View All Chats**: Paginated list with type, member count, message count, and creation date
- **Create Chats**: Create a new group or channel
- **Edit Chats**: Update chat metadata and its ownership
- **Delete Chats**: Permanently remove chats and all associated messages
- **Search & Filter**: Searching and filtering across all groups and channels
- **Sorting**: Sort by Name, Type, Visibility, Created Date, Member Count, or Message Count
- **Member Management**: View and modify chat membership
- **Auto-Add New Users**: Automatically add newly registered user accounts to public chats

## Services Tab

One row per backend service (Telegram, Songbird, Push notifications, Media worker, Storage, TURN server, Database), showing status in the State column, latency and health-check results in the Health column, and the effective outbound proxy. Every row shows the same four actions in the same order — **Edit**, **Proxy**, **Health check**, and **Disconnect** (clear config / unlink, with confirmation) — always visible, never hover-only. Actions that cannot apply to a service stay visible but locked, with a tooltip explaining why (for example "Managed via environment variables").

### Proxies

Every service can set its own proxy URL (Edit/Proxy buttons open a settings modal). Resolution is implicit: a service's own URL when set (**Custom**), otherwise the global proxy at the top of the tab when set and enabled (**Global**), otherwise a direct connection. The global proxy card has a toggle: turning it off disables it without clearing the URL. When `GLOBAL_PROXY_URL` is set via environment, the row locks enabled. Local targets (loopback, `*.internal`) always bypass it. The Telegram row holds the MTProto proxy — the only place `mtproxy://`/`webproxy://` URLs are accepted. The Songbird row holds the Songbird-to-Songbird proxy; only its Proxy button works (there is nothing else to edit, check, or disconnect).

Proxy edits happen in the settings modal: **Okay** keeps your changes as a draft for the Save bar at the top of the tab, while **Cancel** (or the X / backdrop) discards them. Every proxy has its own environment variable (see Environment Variables); when it is set, the input locks and the service row shows an “environment” badge in its State column. Changes flagged "Restart required" (Telegram, Push, Storage, Database, and the global proxy) take effect after a server restart; the same restart prompt appears after saving. The Database proxy applies to remote PostgreSQL only (native `db:*` maintenance tooling bypasses it), and the TURN proxy covers only the Cloudflare credential API — relay media itself is unaffected.

## Settings Tab

Configure runtime settings through the UI (replaces most `.env` variables):

### Categories

#### General

- Debug logging
- Sign up {Public Server}

#### File Upload

- File upload feature enabled
- Max file size per upload
- Max total size per message
- Max files per message
- Video transcoding enabled

#### Message Retention

- File retention period (days)
- Text message retention period (days)

#### Limits

- Max message length (characters)
- Max username length
- Max nickname length

#### Client Behavior

- Message fetch limits
- Message page size
- Cache TTL
- Chat list refresh interval
- Connection health check interval
- SSE reconnect delay
- Search max results
- Pending text message timeout
- Pending file message timeout
- Pending retry interval
- Pending status check interval

#### Storage (Object Storage & Worker)

- Presigned URL expiry in seconds — restart required
- Auto-configure bucket CORS — restart required
- External media worker URL — now in the [Services tab](#services-tab) Media worker Edit modal (nullable, live)
- Worker fallback timeout in ms (live)

#### Realtime (restart required)

- WebSocket heartbeat interval in ms
- WebSocket heartbeat timeout in ms

#### Remote Channel

- Remote Channel feature enabled
- Allow UI toggle for channel owners
- Allow media streaming option
- Tick mode
- Polling and queue configuration

#### Proxies

Proxy settings moved to the [Services tab](#proxies) — each service owns its proxy there (own URL, else the global proxy, else direct).

#### Calls

- Calls master toggle (live)
- Video calls toggle (live)
- Max call duration in minutes (0 = unlimited) — restart required

#### Secret Chats

- Secret chats feature enabled (live) — allows users to start new end-to-end encrypted secret chats. Turning it off blocks new secret chats.

#### Secrets (owner-only)

- Read-only system secrets: Remote channel tick secret, Worker webhook secret, Admin API token. Visible only to the server owner, never to admins.

:::info Environment Override

[Environment variables](./Environment-Variables.md) in `.env` take precedence over database settings. Locked fields indicate an env override is active.

:::

## Logs Tab

View audit logs and system logs:

### Audit Logs

Database-backed logs of admin actions:

- User CRUD operations
- Chat CRUD operations
- Settings changes
- System actions

Each entry includes:

- Timestamp
- Actor (who performed the action)
- Action type and description
- Affected entities

### System Logs

Aggregated logs from multiple sources:

- Systemd journal (if running via systemd)
- Direct log files

## Actions Tab

Perform system administration tasks:

### Database Operations

**Backup**

- Download a timestamped engine-native database backup
- SQLite downloads a `.db` file; PostgreSQL downloads a native `.dump` archive created with `pg_dump`

**Restore**

- SQLite backups can be uploaded and restored while the service is running
- PostgreSQL restore is deliberately offline-only: stop Songbird, then use `npm run db:restore -- -y --file <backup.dump>`

**Vacuum**

- SQLite compacts the database file with `VACUUM`
- PostgreSQL runs native `VACUUM ANALYZE`
- Reclaims unused space and is recommended periodically for large databases

### System Control

**Version Check**

- Check current installed version
- Compare with latest GitHub release
- See if update is available

**Restart Service**

- Restart the Songbird server
- Applies pending changes
- Reconnects all clients

**Stop Service**

- Gracefully stop the Songbird server
- Requires manual start via systemd/Docker

:::warning Permission Requirements

Service control (restart/stop) requires the right setup depending on deployment:

- **Docker**: The `songbird` container must have the Docker socket mounted (`/var/run/docker.sock`). This is included in the default `docker-compose.yaml`. The `SONGBIRD_CONTAINER_NAME` environment variable tells the app which container to target (defaults to `songbird`). See [Install via Docker](./Installation-Docker.md#admin-panel-service-control).
- **Systemd**: The service user must have `sudo` privileges for `systemctl`. See [Troubleshooting](./Troubleshooting.md#admin-panel-issues).

:::

### Danger Zone

**Clear All Messages**

- Delete all messages from all chats
- Preserves chat structure and membership
- Preserves user accounts
- Irreversible operation

**Reset Database**

- Clears users, chats, messages, sessions, and stored message files while preserving the schema and runtime settings
- Irreversible operation

:::danger Irreversible Actions

Danger Zone actions cannot be undone. Always create a backup before proceeding.

:::

## Disabling the Admin Panel

To completely disable the admin panel:

```bash
# In .env
ADMIN_PANEL=false
```

When disabled:

- Admin button hidden from UI
- Admin API endpoints return 403
- Existing owner and admin accounts remain but cannot access panel

## Security Notes

- Admin API uses a separate authentication token (`ADMIN_API_TOKEN`)
- Auto-generated on first run and saved to `.env` (or configured via environment variables in PaaS hosts like Render)
- Emergency admin claim endpoint (`/api/admin/claim`) verifies tokens using timing-safe comparisons and enforces HTTPS/localhost security
- Admin endpoints are localhost-only by default or restricted to authenticated admins
- All admin actions and emergency claims are logged for audit trail
- Rate limiting applies (1000 req/15min as of v0.11.1)

## CLI Alternative

Most admin operations can still be performed via CLI:

```bash
cd /opt/songbird/server

# User management
npm run db:user:create
npm run db:user:edit
npm run db:user:delete
npm run db:user:ban

# Chat management
npm run db:chat:create
npm run db:chat:edit
npm run db:chat:delete

# Database operations
npm run db:backup
npm run db:restore
npm run db:vacuum
npm run db:inspect
```

See [Database Commands](./Database-Commands.md) for full CLI reference.
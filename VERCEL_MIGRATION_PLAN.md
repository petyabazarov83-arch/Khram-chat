# Vercel migration plan (staging only)

## Status

This document is a migration plan, not a completed deployment. Vercel is intended only as a temporary test/staging environment, not the final production host. The messenger itself is intended to remain free for everyone, without advertising or paid features. Work belongs only on `migration/vercel-staging`. Do not merge into `main`, change the current website, point a production domain at Vercel, or create production resources. No paid plan, add-on, or metered billing may be enabled.

## Findings in the current application

- `server.js` creates one Express app, one Node HTTP server, and attaches Socket.IO to that server.
- The process currently calls `server.listen()` and starts a 30-second `setInterval` for time-capsule delivery.
- Online presence is held in a process-local `Map`; Socket.IO rooms and broadcasts are also used for chat, groups, calls, and feature updates.
- `storage.js` signs one-hour file URLs, while `multer.diskStorage` writes uploaded files to `data/uploads`. The download route reads directly from that local directory.
- PostgreSQL is accessed through `DATABASE_URL` and initialized by `auth.initialize()`.

These assumptions cannot simply be carried over to a serverless deployment.

## Target architecture

1. **Vercel Node.js Function**
   - Refactor startup so the Express/HTTP/Socket.IO server can be exported for Vercel instead of unconditionally calling `listen()`.
   - Keep a separate local startup entry point so Docker/local development remains usable.
   - Vercel documents native WebSocket support for Node.js Functions, including Socket.IO. Connections are pinned to a function instance and eventually end at the function duration limit, so the client must reconnect and restore its authenticated subscriptions.
   - Do not assume process memory is shared between function instances.

2. **Shared realtime state**
   - Replace process-local presence as the source of truth with a shared store.
   - Configure a Socket.IO-compatible distributed adapter (Redis-compatible service) so room broadcasts and presence work across instances.
   - Select a provider only after checking its age, terms, free limits, and billing rules. No paid resource may be enabled without explicit approval.

3. **PostgreSQL**
   - Retain the existing schema and `DATABASE_URL` interface where possible.
   - Choose a PostgreSQL provider separately through an eligible Vercel Marketplace integration or another permitted provider.
   - Verify connection pooling, TLS, migration locking, and connection limits before deploying.
   - Run schema initialization safely once; do not allow simultaneous cold starts to race migrations.

4. **Persistent uploads**
   - The Vercel path now deliberately returns HTTP 503 for upload/download routes instead of writing to ephemeral function storage.
   - Persistent object storage and a direct-to-storage upload flow are still required before media uploads can be enabled again. Preserve private access: upload authorization, short-lived signed download links, filename/key validation, and ownership/access checks must remain enforced.
   - Do not make private chat media publicly readable as a shortcut.

5. **Time capsules**
   - Remove the process-local 30-second timer from the Vercel path.
   - Use a scheduled/triggered worker with durable database state and safe row locking. Realtime notifications should be best-effort; clients must be able to recover due capsule events from persistent state after reconnecting.
   - Check the selected Vercel plan's cron frequency limits before relying on scheduled execution.

6. **Frontend compatibility**
   - Keep the existing Socket.IO authentication token flow.
   - Add/verify reconnect behavior, re-authentication, and rejoining personal/group rooms.
   - Move upload clients to the persistent storage flow without changing the user-facing 50 MB limit unless a documented provider limit requires a deliberate product decision.

## Required staging checks

- Health and database readiness endpoints.
- Registration, login, logout/session restore, password recovery, and owner setup.
- Direct and group messaging, history, edits/deletes, online presence, and multi-instance room broadcasts.
- Voice/video call signaling and reconnect after a WebSocket closes.
- Upload/download authorization, expired links, oversized files, and persistence after redeploy.
- All nine signature features, including time capsules while no user is online.
- Mobile browser layout and reconnect behavior.
- No regression to the existing production website or its data.

## Cost and account guardrails

- Vercel is for temporary testing only. Vercel Hobby is limited by its terms to personal/non-commercial use; keep the staging project within those terms.
- Keep paid usage, paid plans, add-ons, and automatic billing disabled unless the account owner explicitly approves them.
- Never commit secrets. Set secrets only in the deployment provider's environment-variable settings; never ask the user to paste them into chat.
- Do not run database or upload backups as part of this migration without explicit approval, because they contain user data.
- Do not point the production domain at staging until all checks pass and the user explicitly approves cutover.


## Implemented on the staging branch

- Vercel exports the HTTP server instead of opening its own listening port.
- Local/Docker startup remains available.
- Socket.IO uses WebSocket transport with automatic reconnect; Redis is required on Vercel for cross-instance rooms and presence.
- Vercel file uploads/downloads are intentionally disabled until durable private object storage is implemented.
- Time-capsule background delivery remains a staging blocker because the local timer is not run in Vercel Functions.

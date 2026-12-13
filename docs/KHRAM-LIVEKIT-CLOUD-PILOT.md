# Khram LiveKit Cloud pilot

Status: planning only. No production code, deployment, database, or environment variables have been changed.

## Goal

Evaluate LiveKit Cloud's free Build plan as a temporary SFU for controlled call tests, especially across different countries and networks. This is not yet a replacement for the existing WebRTC implementation and does not guarantee reachability on networks that block UDP.

## Current call architecture

- The browser creates peer-to-peer RTCPeerConnections.
- The Khram Node.js server relays authenticated signaling events over Socket.IO.
- ICE configuration is fetched from `/api/ice-config`.
- TURN can be configured through server environment variables.
- Socket.IO carries signaling only, not audio/video media.

## Pilot architecture

1. Keep the existing P2P call path intact as a fallback.
2. Add a server-side LiveKit token endpoint protected by the existing authenticated user session.
3. Issue short-lived room tokens only after checking that the authenticated user is allowed to join the requested direct or group call.
4. Keep LiveKit API secret exclusively in server environment variables. Never return it to the browser or commit it to Git.
5. Add an isolated client adapter that joins a LiveKit room, publishes microphone/camera tracks, subscribes to remote tracks, and cleans up on leave/disconnect.
6. Gate the pilot behind a server-side feature flag so production users remain on the existing path until tests pass.
7. Test desktop, Android WebView/native wrapper, and iPhone Safari separately, including cross-network and cross-country cases.

## Security and reliability requirements

- Never accept an arbitrary room name without validating call membership on the server.
- Bind room identity to the authenticated Khram UID; do not trust a UID supplied by the client as proof of identity.
- Use short-lived access tokens with only the permissions required for the call.
- Do not store or log audio/video media.
- Keep the existing call timeout, missed-call records, and call-end behavior working.
- Handle permission denial, reconnects, device changes, and app backgrounding.
- Do not remove the existing ICE/TURN path during the pilot. Some networks may block direct UDP access to the SFU; a TCP/TLS relay fallback may still be necessary.

## Required account configuration (not yet done)

- Create a LiveKit Cloud project under the account holder's supervision if account terms or billing require it.
- Store the LiveKit URL, API key, and API secret as server-only environment variables.
- Do not paste credentials into chat, GitHub files, client JavaScript, or screenshots.
- Confirm the free-plan limits in the LiveKit dashboard before inviting testers. Do not enable paid usage or add payment details for this pilot.

## Rollout plan

- Phase A: inspect and design integration against the current call lifecycle.
- Phase B: implement server token issuance and client adapter on this feature branch only.
- Phase C: run syntax/unit checks and review security boundaries.
- Phase D: test with a small number of trusted devices and networks.
- Phase E: open a pull request for review. Do not merge or deploy to production until the user explicitly approves after successful device tests.

## Current checkpoint

A dedicated branch has been created from `main`: `feature/livekit-cloud-pilot`.

No LiveKit credentials are configured. No calls have been routed through LiveKit yet. No production service has been changed.

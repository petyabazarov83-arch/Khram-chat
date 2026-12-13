# Khram LiveKit Cloud 1:1 prototype

## Goal

Evaluate LiveKit Cloud as an SFU for Khram 1:1 calls. Start on the free testing plan, keep the current direct WebRTC implementation available, and do not change production behavior until real-device tests pass.

## Current call architecture (inspected 13 December 2026)

- `server.js` provides authenticated Socket.IO signaling.
- Direct calls currently use `call-user`, `incoming-call`, `make-answer`, `call-answered`, and `ice-candidate`.
- Group calls currently exchange peer-to-peer offers and answers through `group-call-*` Socket.IO events.
- The browser creates `RTCPeerConnection` objects and sends media directly between participants.
- `GET /api/ice-config` returns public STUN servers and optionally TURN credentials from server environment variables.
- Socket.IO carries signaling only, not audio/video media.
- `package.json` currently has no LiveKit SDK dependency.

## Selected prototype

Use **LiveKit Cloud** first, rather than deploying a self-hosted media server. The project endpoint supplied by the owner is `wss://khram-fk6hli2w.livekit.cloud`.

The LiveKit server SDK documentation specifies that access tokens must be minted by a backend using the API key and API secret. The API secret must never be shipped to the browser or stored in GitHub source. The browser receives only a short-lived participant token.

Official references:
- https://docs.livekit.io/reference/server-sdk-js/
- https://docs.livekit.io/frontends/build/authentication/
- https://docs.livekit.io/frontends/reference/tokens-grants/

## Required server design

1. Add server-only configuration: `LIVEKIT_URL`, `LIVEKIT_API_KEY`, and `LIVEKIT_API_SECRET`.
2. Add an authenticated token endpoint protected by the existing `auth.httpAuth` middleware.
3. Do not let clients choose arbitrary room names or identities. The server must create and track a pending 1:1 call invitation, bind the opaque call ID to the two authenticated user UIDs, and issue room tokens only to those two participants.
4. Give each token only the room-join, publish, and subscribe permissions required for the call, with a short expiry.
5. Apply request throttling, room/participant limits, and cleanup when calls end or time out.
6. Never log API secrets, access tokens, audio, or video.

## Frontend integration plan

1. Add the supported LiveKit browser client SDK.
2. Add a separate LiveKit call path for 1:1 calls; do not rewrite the existing WebRTC path.
3. Keep the existing UI, call history, missed-call timeout, and end-call behavior.
4. If LiveKit setup or connection fails, leave the existing direct WebRTC option available rather than silently switching call state.
5. Add group calls only after 1:1 calls pass testing.

## Test gates

- First verify token issuance and authorization with two test accounts.
- Test desktop-to-desktop, Android-to-Android, Android-to-desktop, and iPhone-to-Android.
- Test users on separate Wi-Fi/mobile networks and in the countries where testers are located.
- Verify microphone/camera permissions, mute, camera switch, reconnect, call timeout, and clean hang-up.
- Check LiveKit Cloud usage limits before expanding testing. Do not enable paid usage or purchase hosting without explicit adult involvement.

## Safety and preservation constraints

- Keep the existing direct WebRTC implementation intact as a fallback.
- Do not change `main`, the production Railway service, or database data during the prototype.
- Do not modify `backup/pre-khram-merge-2026-12-10`.
- Do not expose permanent credentials to clients or commit them to the repository.
- Do not send audio/video through Socket.IO or ordinary HTTP.
- Do not claim cross-country connectivity until it has been tested on real devices and networks.

## Current status

- Existing direct-call and group-call signaling contracts inspected.
- LiveKit Cloud project created by the owner.
- Project endpoint recorded above; no API key or secret is stored in this repository.
- Added the server-side LiveKit token SDK dependency and an isolated authenticated 1:1 call backend in `livekitCalls.js`.
- Added protected call invitation, accept/end signaling, and short-lived participant-token endpoints. Tokens are issued only to the two users attached to a server-created call; clients cannot choose room names or identities.
- Registered the module in `server.js` and added it to the syntax-check script.
- Connected the direct 1:1 call UI to LiveKit: server invitation, accept, short-lived token, room connection, local audio/video publishing, remote audio/video playback, hang-up, and the existing 80-second unanswered-call timeout.
- The browser currently loads the pinned LiveKit client from jsDelivr with an esm.sh fallback. If both CDNs are unreachable on a target network, the SDK should later be bundled and served by Khram itself.
- Group calls and screen sharing remain on the existing WebRTC path; screen sharing is explicitly disabled during a LiveKit 1:1 call until its LiveKit implementation is added.
- No LiveKit environment variables have been set, no deployment has been triggered, and production remains unchanged. This branch still requires syntax/runtime tests and real device testing before any merge.

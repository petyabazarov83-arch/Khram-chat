# Khram Relay prototype

## Goal

Prototype a first-party media relay for Khram calls without depending on a third-party TURN credential provider.

## Current call architecture

- `server.js` provides authenticated Socket.IO signaling for direct and group calls.
- `GET /api/ice-config` currently returns public STUN servers and optionally static TURN credentials from environment variables.
- The browser creates WebRTC peer connections; Socket.IO forwards offers, answers, and ICE candidates. It does not carry the audio/video media stream.

## Proposed direction

Use a dedicated WebRTC SFU (Selective Forwarding Unit), initially evaluating mediasoup.

An SFU is different from a TURN server:
- TURN forwards encrypted peer-to-peer packets when a direct route cannot be established.
- An SFU terminates WebRTC transport at the server and forwards media tracks to other participants. This is useful for group calls and can also support 1:1 calls, but it changes the call architecture.

## Non-negotiable constraints

- Keep the existing direct WebRTC path as the default during the experiment.
- Do not change production call behavior or merge this prototype automatically.
- Do not send audio/video through Socket.IO or ordinary HTTP endpoints.
- Keep DTLS-SRTP transport encryption enabled; never log or persist media.
- Authenticate every room join and verify group membership server-side.
- Apply room/participant limits, rate limits, and resource limits.
- Do not expose server secrets or permanent credentials to clients.
- Do not claim cross-country connectivity until tested on real networks and devices.

## Hosting gate

A real SFU needs a host that supports inbound UDP media ports, suitable public networking, and enough bandwidth/CPU. The current app hosting service must not be assumed to support this merely because it hosts the Node.js signaling server.

Before implementing media transport, verify:
1. UDP port range can be opened and reached from the public internet.
2. The service has a stable public IP or supported public UDP ingress.
3. TLS certificate/domain and ICE configuration can be supplied.
4. Bandwidth limits and costs are understood.

If the current host cannot meet these requirements, deploy the SFU as a separate service on a UDP-capable host. Do not silently fall back to a paid plan.

## Prototype phases

1. Inspect and document the existing browser call lifecycle and signaling contracts.
2. Validate hosting/network requirements before adding an SFU dependency.
3. Build an isolated 1:1 SFU proof of concept on a feature branch.
4. Add group-call support only after 1:1 media is stable.
5. Test Android, desktop, and iPhone across separate Wi-Fi/mobile networks and multiple countries.
6. Keep the existing P2P path available as a fallback until the prototype passes tests.

## Current hosting finding (December 2026)

The current Khram application runs on Railway. Railway public networking documents HTTP/HTTPS ingress, and its TCP Proxy exposes raw TCP services. Railway private networking allows UDP only between services inside the same Railway environment; it is not public ingress for browsers and phones. Therefore, do not assume a public mediasoup UDP listener can be reached through the current Railway app service. A public SFU will likely need a separate UDP-capable host, or a separately validated transport design. This must be confirmed before spending money or changing production.

## Current status

Branch created from `main`: `feature/khram-relay-prototype`.

No production files, deployment settings, database data, or existing backup branches have been changed.

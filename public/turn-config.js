// TURN config for WebRTC.
// Preferred: fetch fresh short-lived Cloudflare TURN iceServers from a same-origin
// endpoint served by a Cloudflare Worker on a schedule (every ~23h).
// Fallback: bundled static iceServers (may expire).

export const TURN_CREDENTIALS_ENDPOINT = "/turn-credentials";

const fallbackIceServers = [
  {
    urls: [
      "stun:stun.cloudflare.com:3478",
      "stun:stun.cloudflare.com:443"
    ]
  },
  {
    urls: [
      "turn:turn.cloudflare.com:3478?transport=udp",
      "turn:turn.cloudflare.com:3478?transport=tcp",
      "turns:turn.cloudflare.com:5349?transport=tcp",
      "turn:turn.cloudflare.com:443?transport=udp",
      "turn:turn.cloudflare.com:80?transport=tcp",
      "turns:turn.cloudflare.com:443?transport=tcp"
    ],
    username: "g02b6ca169644d77c0f29403630843835e899d97bbaf73c6498fdc57e836bc41",
    credential: "52a7dabf774ac46b8217ac7c1d961520a5b5b14f59c5ef9db910d2f4a07189a0"
  }
];

export const iceServers = fallbackIceServers;

export async function getIceServers() {
  try {
    const response = await fetch(TURN_CREDENTIALS_ENDPOINT, {
      method: "GET",
      cache: "no-store",
      headers: { "Accept": "application/json" }
    });
    if (!response.ok) {
      throw new Error(`TURN credentials endpoint returned HTTP ${response.status}`);
    }
    const data = await response.json();
    if (Array.isArray(data?.iceServers) && data.iceServers.length > 0) {
      return data.iceServers;
    }
    throw new Error("TURN credentials endpoint response missing iceServers.");
  } catch (error) {
    console.warn("Using fallback TURN config:", error);
    return fallbackIceServers;
  }
}

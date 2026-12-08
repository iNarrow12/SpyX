<div align="center">

<img src="src/logo.jpeg" alt="SPYX logo" width="720">

</div>

**Private, one-to-one, real-time camera streaming in the browser—one authenticated host, one trusted viewer, peer-to-peer media. Used as a medium to cheat on exams, cheat in exams**

<div align="center">

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Firebase](https://img.shields.io/badge/Firebase-Auth%20%7C%20RTDB%20%7C%20Hosting-FFCA28?logo=firebase&logoColor=black)](https://firebase.google.com/)
[![WebRTC](https://img.shields.io/badge/WebRTC-peer--to--peer-6b5cf6?logo=webrtc&logoColor=white)](https://developer.mozilla.org/en-US/docs/WebRTC_API)
[![JavaScript](https://img.shields.io/badge/JavaScript-ES%20modules-F7DF1E?logo=javascript&logoColor=black)](https://developer.mozilla.org/en-US/docs/Web/JavaScript)

</div>

SPYX is a static web app for sharing a live camera stream with a single viewer. The host may protect a stream with a password, the viewer can talk back with an optional microphone, and screenshots stay local in the browser. Firebase Authentication handles accounts and Firebase Realtime Database handles presence, the stream directory, and WebRTC signaling — there is no custom media server and no custom REST API.

---

## Table of contents

- [🎬 Video](#video)
- [🚀 Overview](#overview)
- [✨ Features](#features)
- [📋 Requirements](#requirements)
- [📦 Installation](#installation)
- [⚡ Quick start](#quick-start)
- [🎛️ Usage](#usage)
  - [Studio (host)](#studio-host)
  - [Viewer](#viewer)
  - [Embed viewer](#embed-viewer)
  - [API documentation](#api-documentation)
- [⚙️ How it works](#how-it-works)
- [🗂️ Project structure](#project-structure)
- [🧩 Component reference](#component-reference)
- [🔧 Configuration](#configuration)
- [🚀 Deployment](#deployment)
- [🧹 Cleanup](#cleanup)
- [⚠️ Limitations](#limitations)
- [🔒 Security notes](#security-notes)
- [🛠️ Troubleshooting](#troubleshooting)
- [🙏 Credits](#credits)
- [📄 License](#license)

---

## Video

Full demo video of SPYX in action (local file — click the poster to play):

<div align="center">

<a href="src/Video.mp4"><img src="src/demo.gif" alt="Watch the SPYX demo video" width="720"></a>

</div>

---

## Overview

SPYX has **no custom REST server**. Its backend surface is:

- **Firebase Auth** — accounts and sign-in (usernames are mapped to alias emails, see [Configuration](#configuration))
- **Firebase Realtime Database** — presence, the public stream directory, room signaling (`offer`/`answer`/ICE candidates), and security-rule authorization
- **WebRTC** — the actual camera/microphone media, sent directly between host and viewer
- **An embed page** (`/embed`) for showing a stream inside another site

The full API documentation (module APIs, database contract, signaling payloads, embedding, custom-viewer flow, and testing tools) is published on the website as a password-protected Swagger GUI at `/api-docs` — see [API documentation](#api-documentation) under Usage.

### API at a glance

| Operation | Where | Access |
| --- | --- | --- |
| Sign in | `POST /identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=<WEB_API_KEY>` | Public (returns an ID token) |
| List active streams | `GET /streamDirectory.json` | Signed-in (`auth` query param) |
| List online clients | `GET /presence.json` | Signed-in |
| Publish presence | `PUT /presence/{userUid}.json` | Own UID only |
| Streamer-live check | `GET /rooms/{hostUid}/hostUid.json` | Signed-in |
| Join requests | `GET/DELETE /rooms/{hostUid}/joinRequests[/{requestId}].json` | Host reads; viewer deletes own |
| ICE servers | `GET /turn-credentials` | Public if deployed; app falls back to bundled servers |

> [!NOTE]
> Full interactive docs (schemas, payload examples, Try-it-out) live at **`/api-docs`** on the deployed site — publicly reachable, password-protected in the browser (ask a maintainer). The spec itself is `public/ui/openapi.yaml`, and ready-made emulator requests are in `postman/api-collection.json`. Against production, treat these as read-only examples; do writes only against the local emulator.

---

## Features

- One-to-one live camera streaming over WebRTC at native resolution, letterboxed (never cropped) in every browser
- Optional stream password — verified by a PBKDF2 proof in the browser; the plaintext password is never written to the database
- Viewer talkback microphone with mute/unmute (declining the mic prompt still allows watching)
- Live client directory and presence panel — streamers and online clients in one list, connect straight from the panel
- Local screenshots saved automatically to IndexedDB in the browser only (never uploaded), with a gallery and full-window viewer
- Embeddable viewer page (`/embed`) for another website via a single iframe
- Swagger API documentation at `/api-docs` plus a ready-to-import Postman collection for local backend testing
- Liquid-glass UI with real refraction, raised “bump corner” edges on buttons and panels (toggleable in Settings), and a slowly drifting aurora background
- Firebase Emulator workflow for local development, with automated security-rules tests

---

## Requirements

| Requirement | Notes |
| --- | --- |
| Modern browser | Camera, microphone, WebRTC, IndexedDB, and Web Crypto are used. |
| Secure context | HTTPS, or `localhost` on the same device. Mobile camera/mic and password proofs do not work over plain LAN HTTP. |
| Node.js 18+ and npm | Needed for the Firebase CLI, emulators, and tests. There is no build step. |
| Java on `PATH` | Required by the Realtime Database emulator and `npm run test:rules`. |
| Firebase project | Email/Password Authentication and Realtime Database enabled (see Installation). |
| Internet access | The Firebase JS SDK is loaded from `gstatic.com`, and restrictive networks may need TURN (see Configuration). |

---

## Installation

```powershell
git clone <this-repository> SPYX
cd SPYX
npm install
```

Then point the app at **your own** Firebase project (the committed config is a placeholder — the app detects this and shows a setup notice until you fill it in):

1. `npx firebase login`
2. `npx firebase use --add` — select your project (this writes `.firebaserc`)
3. Copy your Firebase Web App settings into `public/firebase-config.js` — use the exact `databaseURL` shown in Firebase Console alongside your `apiKey`, `authDomain`, `projectId`, and `appId`

---

## Quick start

```powershell
npm run dev
```

This starts the Auth (9099), Database (9000), and Hosting (5000) emulators with the Emulator Suite UI enabled (default `http://127.0.0.1:4000`). Then:

1. Open `http://localhost:5000`, create an account, and sign in (Studio).
2. (Optional) open Settings (gear icon) and set a stream password.
3. Choose **Stream my camera** and allow camera access.
4. In a second browser/profile (or device on the deployed HTTPS site), sign in with a different account, open the Viewer page, and connect from the Clients panel.
5. Stop everything any time with `Ctrl+C` in the terminal running `npm run dev`.

---

## Usage

### Studio (host)

- Sign in, optionally set a password in Settings, then **Stream my camera**.
- While live, your entry appears in every signed-in viewer’s Clients panel.
- Controls under the preview: mute the viewer’s talkback audio, toggle your camera, take a local screenshot, end the stream.
- Stopping the stream (or closing the tab) removes your directory entry and room via `onDisconnect`.

### Viewer

- Sign in and open the Viewer page — the Clients panel merges streamers and online clients.
- Click a streamer, enter the stream password if one is set, and connect. Allow the microphone prompt to talk back, or decline to watch listen-only.
- Mute/unmute your microphone or disconnect from the controls under the video.

### Embed viewer

Embed a single host’s stream on another site with an iframe:

```html
<iframe
  src="https://YOUR-APP-DOMAIN/embed?host=HOST_UID&autoconnect=1"
  allow="microphone; autoplay; fullscreen; camera"
  style="width: 100%; aspect-ratio: 16 / 9; border: 0;"
></iframe>
```

The embed viewer still requires sign-in (database rules require an authenticated user). `host` (or `room` / `id`) pre-fills the host UID and `autoconnect=1` connects after sign-in. Keep the `allow` attributes or mic/camera prompts fail inside the iframe.

### API documentation

Interactive OpenAPI documentation runs on the website itself:

- **GUI:** `/api-docs` (also `/api-docs.html`) — publicly reachable, password-protected in the browser (ask a maintainer for the password). Click **Authorize**, paste an ID token from `signInWithPassword`, then **Try it out** against the emulator or production server.
- **Spec:** `public/ui/openapi.yaml` (Firebase Auth sign-in, Realtime Database REST paths, `/turn-credentials`)
- **Postman/Thunder Client:** import `postman/api-collection.json` for local-emulator requests (sign-in helper included)

---

## How it works

```
Host (Studio, sender.js) ──presence/directory──▶ Firebase Realtime Database ◀──presence── Viewer (viewer.js)
        │                        ▲   rooms/{hostUid}: joinRequests, offer/answer, ICE        │
        │                        └──────────────── signaling via rules-checked paths ─────────┘
        └────────── WebRTC media (camera + talkback mic, direct peer connection) ─────────────┘
```

1. **Sign-in and presence.** Both pages publish `presence/{uid}` on sign-in (removed on sign-out and via `onDisconnect`).
2. **Go live.** The host creates `rooms/{hostUid}` and publishes `streamDirectory/{hostUid}`, which is what viewers see as a connectable streamer.
3. **Join request.** The viewer writes `rooms/{hostUid}/joinRequests/{requestId}` — with a PBKDF2 password proof when the stream is protected.
4. **Approval.** The host verifies the proof in memory and, only on a match with no viewer already assigned, sets `viewerUid` and approves the request (clearing the proof).
5. **Signaling.** The host writes `offer`, the approved viewer answers, and both sides exchange ICE candidates under their own UIDs. Media then flows directly over WebRTC.
6. **Talkback.** The viewer’s microphone is added as a send-direction track in the answer; the host hears it through the audio control and can mute it locally.
7. **Teardown.** Normal stop, tab close, or the viewer’s disconnect marker all trigger cleanup: signaling nodes and the directory entry are removed and the viewer slot is released for the next viewer.

---

## Project structure

```
SPYX/
├── README.md
├── LICENSE                     # MIT license
├── firebase.json               # Hosting rewrites/headers, emulator ports
├── .firebaserc                 # Firebase project selection (yours to set)
├── package.json
├── firebase/
│   └── database.rules.json     # Authoritative Realtime Database rules
├── postman/
│   └── api-collection.json     # Emulator API requests (Postman/Thunder Client)
├── src/
│   ├── logo.jpeg               # Project logo / banner (README header)
│   ├── demo.gif                # Animated demo preview (from Video.mp4)
│   └── Video.mp4               # Demo video
├── tests/
│   └── stream-directory-rules.js
└── public/
    ├── firebase-config.js      # Your Firebase web config (placeholder by default)
    ├── firebase.js             # SDK init + emulator wiring
    ├── cam.js / mic.js         # Camera and microphone media
    ├── session-password.js     # Salt + PBKDF2 password proof
    ├── turn-config.js          # ICE servers (/turn-credentials + fallback)
    └── ui/
        ├── index.html / viewer.html / embed.html   # Pages
        ├── api-docs.html / .css / .js              # Swagger docs (password gate)
        ├── openapi.yaml                            # OpenAPI spec
        ├── swagger-ui.css / swagger-ui-bundle.js / swagger-ui-standalone-preset.js
        ├── styles.css / liquid-glass.js            # Theme + refraction/bump effects
        ├── sender.js / viewer.js / embed.js        # Page controllers
        ├── auth-ui.js                              # Sign-in/account/refresh UI
        ├── directory.js / presence.js              # Clients list + presence
        ├── panel-tabs.js / shots.js / shot.*       # Tabs + local screenshots
        └── api-docs.js                             # Docs password gate + Swagger init
```

There are no Cloud Functions, custom server routes, TypeScript build, or bundler — the browser imports the Firebase JS SDK 11.6.0 modules from `gstatic.com`.

---

## Component reference

### `public/firebase.js` + `firebase-config.js`

Exports `app`, `auth`, `database`, and `isFirebaseConfigured`. The config file holds your Firebase web settings (placeholder values by default — the app shows a setup notice until you fill them in). On `localhost`/`127.0.0.1` the SDK connects to the local Auth (9099) and Database (9000) emulators; elsewhere it uses production.

### `public/cam.js` — camera

- `startCameraPreview(videoElement)` — video-only `getUserMedia` into the preview element
- `createCameraVideoStream(videoElement)` — cloned copy of the live camera track for the viewer
- `addCameraTracks(connection, stream)` / `stopCameraStream(stream, videoElement?)`

The outgoing track is the camera's own cloned track at native resolution (the viewer letterboxes it). Never replace this with a canvas capture stream: browsers stop repainting canvases while the tab is hidden, which froze viewers on a black frame.

### `public/mic.js` — microphone talkback

- `requestMicrophoneStream()` — audio-only access (denial is fine; watching still works)
- `prepareToReceiveMicrophone(connection)` / `configureMicrophoneAnswer(connection, stream?)` — recvonly transceiver that becomes sendonly with a mic track, inactive without
- `setMicrophoneEnabled`, `stopMicrophoneStream`, `playRemoteMicrophone`, `stopRemoteMicrophone`

### `public/session-password.js` — stream passwords

`createSessionPasswordSalt()` (16 random bytes, Base64) and `deriveSessionPasswordProof(password, salt)` (PBKDF2-HMAC-SHA256, 150k iterations). Secure context required; the plaintext password is never stored or sent.

### `public/turn-config.js` — ICE servers

`TURN_CREDENTIALS_ENDPOINT` (`/turn-credentials`), `iceServers` (static fallback), and async `getIceServers()` which tries the endpoint first. Used by the host, viewer, and embed pages — see [Configuration](#configuration) for refreshing expired TURN credentials.

### `public/ui/auth-ui.js` — accounts

`setupAuth(onSignedIn, onBeforeSignOut)` wires the shared sign-in form, account creation, sign-out, auth-state listener, and the **Refresh app** button (refetches the page + main assets with cache reload, keeping the session). Usernames are 3–24 chars (`[A-Za-z0-9][A-Za-z0-9_-]{2,23}`) mapped to alias emails under `accounts.example.com`; real emails also work for existing accounts. No password-reset flow.

### `public/ui/directory.js` + `presence.js` — who’s online

`subscribeClientDirectory({ onUpdate, onError })` merges `streamDirectory` (only while streaming) with `presence` (every signed-in client) into one sorted list and returns an unsubscribe function. `buildClientRow(entry, options)` renders a panel row (avatar, name, role tag, UID, Connect enabled only for watchable streamers). `startPresence(uid, name)` publishes `presence/{uid}` with `onDisconnect` cleanup and returns a stop function for sign-out.

### `public/ui/panel-tabs.js` + `shots.js` — tabs and screenshots

`mountPanelTabs({ tabs, panels })` switches Clients/Screenshots (the tab marked `is-active` in markup wins initially). `shots.js` stores captures in IndexedDB — never uploaded: `captureVideoFrame`, `saveVideoShot`, `listShots`, `getShot`, `deleteShot`, `clearShots`, `openShotInNewTab`, `mountShotGallery` (returns `{ refresh }`). The full-window viewer is a real page (`/ui/shot.html`) because blob pages cannot load the external stylesheet under the site CSP.

### `public/ui/liquid-glass.js` — visual effects

No exports. Adds real refraction to glass elements (canvas displacement map + SVG backdrop filter + specular rim layer, regenerated on resize) and wires the Settings “Bump corners” toggle (`liquid-bump-enabled` in `localStorage`). Purely visual, with a plain-blur fallback.

### Page controllers

- `sender.js` — Studio host: camera preview, room/directory publishing, join approvals, offer/ICE, viewer-talkback playback. No exports.
- `viewer.js` — Viewer: directory browsing, join requests, answer/ICE, mic talkback, disconnect cleanup. No exports.
- `embed.js` — fixed-host embeddable viewer (`/embed?host=…&autoconnect=1`). No exports.
- `api-docs.js` — password gate + Swagger UI initializer for `/api-docs`. No exports.

---

## Configuration

| Item | Location | Notes |
| --- | --- | --- |
| Firebase web config | `public/firebase-config.js` | Your `apiKey`, `authDomain`, `databaseURL`, `projectId`, `appId`. Browser config, not a secret — security comes from Auth + rules. |
| Project selection | `.firebaserc` | Set with `firebase use --add`. |
| Database rules | `firebase/database.rules.json` | Wired via `firebase.json` (`database.rules`). Deploy with `firebase deploy --only database`. |
| ICE servers | `public/turn-config.js` | `TURN_CREDENTIALS_ENDPOINT` + static `fallbackIceServers`. See TURN credentials below. |
| Emulator ports | `firebase.json` | Auth 9099, Database 9000, Hosting 5000, Emulator UI enabled (default 4000). |
| Docs password gate | `public/ui/api-docs.js` | Browser-side gate for `/api-docs` only; source of truth for docs content is `public/ui/openapi.yaml`. |
| Bump effect toggle | Settings sheet + `localStorage` key `liquid-bump-enabled` | Default on. |

### TURN credentials

`turn-config.js` first tries `GET /turn-credentials` expecting `{ "iceServers": [...] }`, then falls back to the bundled static servers — which **expire**. To refresh manually with Cloudflare TURN:

1. Generate credentials with your TURN key ID/token (secret — never commit it):

   ```powershell
   curl.exe https://rtc.live.cloudflare.com/v1/turn/keys/$TURN_KEY_ID/credentials/generate-ice-servers `
     --header "Authorization: Bearer $TURN_KEY_API_TOKEN" `
     --header "Content-Type: application/json" `
     --data '{"ttl": 86400}'
   ```

2. Paste the returned `iceServers` into `fallbackIceServers` in `public/turn-config.js`.
3. Reload locally, or deploy hosting (`npx firebase deploy --only hosting`).

Alternatively serve `GET /turn-credentials` yourself (e.g. a Cloudflare Worker holding the key/token as secrets, regenerating on a timer and caching the result) — the app picks it up automatically. If a TURN key secret is ever leaked, rotate/revoke it in Cloudflare immediately.

---

## Deployment

Review the selected Firebase project before publishing:

```powershell
npm run deploy
npx firebase deploy --only hosting
npx firebase deploy --only database
```

`npm run deploy` publishes both Hosting and Realtime Database rules. Hosting serves the app at the HTTPS URL printed by the Firebase CLI — camera use on mobile requires that HTTPS origin. A Hosting-only change does not require deploying database rules.

---

## Cleanup

Stop the emulators with `Ctrl+C` in the `npm run dev` terminal. To reset local state:

- **Screenshots:** use **Clear** in the Screenshots tab, or clear this site’s data in the browser (IndexedDB) — screenshots never leave the browser profile.
- **Emulator data:** stop the dev server, delete `.firebase/emulator-data/`, then restart `npm run dev` for a fresh local database (this folder is git-ignored and never deployed).
- **Dependencies:** delete `node_modules/` and reinstall with `npm install` if the tree gets into a bad state.

---

## Limitations

- **Single streamer, single viewer:** each stream supports exactly one streamer (host) and one viewer at a time — multiple viewers cannot watch the same stream simultaneously, and multiple streamers cannot share one room/session. Additional viewers must wait for the current viewer slot to be released.

---

## Security notes

- The database rules in `firebase/database.rules.json` are authoritative. Every room key is the host’s Auth UID; only the host can assign `viewerUid` or set join-request status (and must clear the proof when deciding).
- Password protection is lightweight: the host client verifies the PBKDF2 proof, and the salt is readable by signed-in users, so treat it as casual access control — strong protection needs a trusted backend verifier/rate limiter. Use 8+ character stream passwords.
- Never commit TURN key tokens or Firebase service-account keys. `public/firebase-config.js` is public browser config; its security depends on Authentication and the rules.
- Tighten `frame-ancestors` in `firebase.json` if embedding should be limited to your own domains (it currently allows broadly for local development).
- The `/api-docs` password prompt is a browser-side gate for a static site, not a substitute for real authentication if the contents ever become sensitive.

---

## Troubleshooting

- **`auth/configuration-not-found`:** enable Email/Password under Firebase Console → Authentication → Sign-in method, and confirm `public/firebase-config.js` points at the same project.
- **Camera unavailable on a phone:** use the deployed HTTPS site — mobile camera and Web Crypto require a secure context. `localhost` on a phone refers to the phone itself.
- **Viewer stuck waiting:** the host is offline, the request was denied, or the password was wrong.
- **Connect fails across networks:** TURN credentials have likely expired — refresh them per [Configuration](#configuration).
- **`permission_denied` from the database:** auth missing, wrong UID/path, or the rules blocked the write (check `firebase/database.rules.json`).
- **Mic not heard:** permission denied, track muted, or autoplay blocked — use the audio controls.
- **Embed blocked:** check the browser console for a CSP `frame-ancestors` violation.
- **`npm run test:rules` will not start:** install Java, put it on `PATH`, and rerun.
- **Old page still showing:** use **Refresh app** in Settings (or hard-refresh) — hosting sends no-cache headers for HTML/JS/CSS. Note a stream already in progress keeps its existing peer connection; restart it after media-code changes.

---

## Credits

- **Firebase** — Authentication, Realtime Database, Hosting, and the local Emulator Suite
- **WebRTC** — browser peer-connection and media APIs
- **Swagger UI** — interactive OpenAPI documentation, vendored locally under Apache-2.0 (see `public/ui/swagger-ui-LICENSE.txt`)
- **Uiverse.io by Uncannypotato69** — the bump-corner checkbox effect adapted in `styles.css`/Settings (MIT, credited in code)
- **Liquid-glass refraction** — displacement-map technique adapted from a supplied React component into the vanilla port in `public/ui/liquid-glass.js`

SPYX is an independent project and is not affiliated with or endorsed by Firebase/Google, Swagger/OpenAPI, or any referenced vendor.

---

## License

MIT — see [LICENSE](LICENSE). Vendored Swagger UI assets remain under their Apache-2.0 license (`public/ui/swagger-ui-LICENSE.txt`).

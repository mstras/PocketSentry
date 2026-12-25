<img src="assets/logo.svg" width="72" alt="" />

# PocketSentry

A self-hosted WebSocket signaling server, web dashboard, and Kotlin Android app for remotely toggling live **Video + Audio** or **Audio Only** streaming over WebRTC, with local browser recording support.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/dashboard-dark.png" />
  <img src="assets/dashboard-light.png" alt="PocketSentry dashboard with one phone streaming video, one streaming audio, and two more in the list" />
</picture>

## Architecture

```mermaid
flowchart LR
    Browser["Web Dashboard (Browser)"] <-- "WSS Commands & WebRTC Signaling" --> Server["Node.js WebSocket Server"]
    Server <-- "WSS Commands & WebRTC Signaling" --> Phone["Android App (MonitorService)"]
    Phone -- "Live WebRTC Video / Audio Stream" --> Browser
```

## Project Structure

- `server/` — Node.js Express + WebSocket signaling server and web dashboard (`public/`).
- `android/` — Kotlin Android app with a foreground service (`MonitorService`), WebSocket signaling (`SignalingClient`), and WebRTC streaming (`WebRtcClient`).
- `assets/` — Logo and screenshots.

---

## 1. Run the Self-Hosted Server

### Option A: Docker (Recommended)

```bash
docker compose up -d
docker logs pocketsentry-server
```

The log shows a **setup code**. Open `http://localhost:8080`, enter the code, and create your admin account.

Accounts and paired devices are stored in `./data`, so keep that folder. Optional settings go in a `.env` file next to `docker-compose.yml`:

| Setting | What it does |
| --- | --- |
| `HOST_PORT` | Port on the host. Default `8080`. |
| `PUBLIC_URL` | Address your phones use, such as `https://sentry.example.com`. Pre-fills pairing codes. |

### Option B: Node.js Directly

Needs Node.js 22.13 or newer.

```bash
cd server
npm install
npm start
```

`PORT`, `PUBLIC_URL`, `DATA_DIR` and `TRUST_PROXY` can be set as environment variables. `TRUST_PROXY` lists the proxies whose forwarded headers are believed. By default that is any private address.

### Remote access

Put the server behind a reverse proxy with TLS, such as Caddy, Nginx or Pangolin. Over plain `http://`, logins and device keys can be read by others on the network.

If the proxy has its own login page, phones can't get past it. Turn it off for this hostname, or bypass it for `/ws` and `/api/pair`.

### Forgot the password?

```bash
docker exec pocketsentry-server node reset-login.js
docker restart pocketsentry-server
docker logs --tail 20 pocketsentry-server
```

This gives you a new setup code. Paired devices are kept.

---

## 2. Install the Android App

1. Download `PocketSentry-debug.apk` from [Releases](https://github.com/mstras/PocketSentry/releases), or open `android/` in **Android Studio** and build it.
2. Install it on the phone, directly or with `adb install PocketSentry-debug.apk`. If Android refuses to update an older copy, uninstall that copy first.

## 3. Pair a Phone

1. In the dashboard, choose **Add device**, check the server address, and create a code.
2. In the app, tap **Scan QR code**, or type the address and code. Codes work once and expire after 5 minutes.
3. Tap **Start monitoring** and allow Camera, Microphone and Notifications.
4. *(Optional)* Tap **Battery settings** if the phone will sit idle for long periods.

Each phone gets its own key, so removing one from the dashboard doesn't affect the others.

---

## 4. Using the Web Dashboard

Phones you are watching appear under **Live now**. The rest are listed below.

- **Watch** streams video and sound. **Listen** streams sound only. You can watch several phones at once, and switch a live one between the two.
- **Stop** turns off the phone's camera and microphone. Closing the dashboard does too.
- **Record** saves the stream in your browser and downloads a `.webm` file when stopped.
- The **…** menu renames or removes a phone.
- **Light**, **Dark** and **System** set the theme. The choice is remembered in that browser. The app has its own switch.

One browser can watch a phone at a time. A second one is offered **Take over**.

## Upgrading from 0.1

`AUTH_TOKEN` is gone. Update the server and the app together, create your admin account, then pair each phone.

## License

Copyright © 2026 Michael Strasser. All rights reserved. The source code is published for viewing only: it may not be used, copied, modified, hosted or redistributed without written permission. See [LICENSE](LICENSE).

The bundled Instrument Sans and JetBrains Mono fonts are under the SIL Open Font License. Their license files are in `server/public/fonts/` and `android/app/src/main/assets/licenses/`.

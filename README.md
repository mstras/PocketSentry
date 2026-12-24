# PocketSentry

A self-hosted WebSocket signaling server, web dashboard, and Kotlin Android app for remotely toggling live **Video + Audio** or **Audio Only** streaming over WebRTC, with local browser recording support.

![PocketSentry UI Render](assets/pocketsentry-render.jpg)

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
- `assets/` — UI render previews.

---

## 1. Run the Self-Hosted Server

### Option A: Docker (Recommended)

```bash
AUTH_TOKEN="your-strong-secret-token" docker compose up -d --build
```

Or with `docker` directly:
```bash
docker build -t pocketsentry-server ./server
docker run -d --name pocketsentry-server -p 8080:8080 -e AUTH_TOKEN="your-strong-secret-token" pocketsentry-server
```

### Option B: Node.js Directly

```bash
cd server
npm install
AUTH_TOKEN="your-strong-secret-token" PORT=8080 npm start
```

On Windows PowerShell:
```powershell
cd server
npm install
$env:AUTH_TOKEN="your-strong-secret-token"
$env:PORT="8080"
npm start
```

Open `http://localhost:8080` in your browser, enter your `AUTH_TOKEN`, and click **Connect**.

> **Important for remote access:** Browsers only allow WebRTC on `https://` origins (or `http://localhost`). For remote use over the internet, put the server behind a reverse proxy with TLS (such as Caddy or Nginx + Let's Encrypt) and connect using `wss://your-domain.com/ws`.

---

## 2. Build & Sideload the Android App

1. Open the `android/` folder in **Android Studio**.
2. Sync Gradle and build a signed APK (**Build > Generate Signed Bundle / APK > APK**), or build a debug APK for testing.
3. Enable **Developer Options > USB Debugging** on your Android device and install via ADB:
   ```powershell
   adb install app\build\outputs\apk\debug\app-debug.apk
   ```
4. Open **PocketSentry** on the phone:
   - Enter your WebSocket URL (e.g., `wss://your-domain.com/ws`, or `ws://10.0.2.2:8080/ws` on the Android Emulator).
   - Enter the same `AUTH_TOKEN`.
   - Tap **Start Remote Monitor Service** and grant Camera, Microphone, and Notification permissions.
   - *(Optional)* Exempt the app from Battery Optimization in Android Settings if the phone will sit idle for long periods.

---

## 3. Using the Web Dashboard

- **Start Video + Audio**: Remotely starts camera + microphone capture and streams to the dashboard.
- **Start Audio Only**: Remotely starts microphone-only capture for live listening.
- **Stop Stream**: Stops camera/mic capture on the phone while keeping the signaling connection open.
- **Record Locally**: Records the incoming live stream in your browser and downloads a `.webm` file when stopped.

## License

Copyright © 2026 Michael Strasser. All rights reserved. The source code is published for viewing only: it may not be used, copied, modified, hosted or redistributed without written permission. See [LICENSE](LICENSE).

<img src="assets/logo.svg" width="72" alt="" />

# PocketSentry

Turn spare Android phones into cameras and microphones you can check from any browser. You host the server, and nothing goes through a cloud account.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/hero-dark.png" />
  <img src="assets/hero-light.png" alt="PocketSentry dashboard with two live phones, next to the Android app" />
</picture>

## Features

- **Several phones at once**, each with its own video, audio-only and stop controls
- **Front or rear camera**, switched from the dashboard while you watch
- **QR code pairing.** Every phone gets its own key, which you can revoke from the dashboard
- **Password-protected dashboard** with one admin account
- **Recordings library** on your server, with playback, search, sharing and downloads
- **Transcripts** by sending a recording's sound to [pocket-sync](https://github.com/mstras/pocket-sync)
- **Light, dark and system themes** in the dashboard and the app
- **Clear signs of streaming.** The app turns solid amber and shows a notification, and the camera and microphone turn off when nobody is watching

## Quick start

You need Docker, and a phone with Android 8.0 or newer.

**1. Start the server.** Save [`docker-compose.yml`](docker-compose.yml) in a new folder. To change the port or set a public address, also save [`.env.example`](.env.example) there as `.env` and edit it. Then run:

```bash
docker compose up -d
docker logs pocketsentry-server
```

**2. Create your account.** Open `http://localhost:8080`, or use the server's IP address from another computer. Enter the setup code from the log and choose a username and password.

**3. Install the app.** On the phone, download `PocketSentry.apk` from [Releases](https://github.com/mstras/PocketSentry/releases) and open it.

**4. Pair the phone.** In the dashboard, choose **Add device** and check the server address. In the app, tap **Scan QR code**, or type the address and code. Each code works once and expires after 5 minutes.

![Pairing dialog with a QR code and a short code](assets/pairing.png)

**5. Start monitoring.** In the app, tap **Start monitoring** and allow the camera, microphone and notifications. The phone shows as **Ready** in the dashboard. If it will sit idle for long periods, also tap **Battery settings** and allow it to run in the background.

![The Android app before pairing, ready, and streaming](assets/app-screens.png)

## Using the dashboard

Phones you are watching appear under **Live now**. The rest are listed below.

| Control | What it does |
| --- | --- |
| **Watch** | Streams video and sound |
| **Listen** | Streams sound only |
| **Sound** / **Video** | Switches a live stream between sound only and video |
| **Flip** | Switches between the phone's front and rear camera during a video stream. Each phone starts with the one you used last |
| **Record** / **Finish** | Saves the stream to [Recordings](#recordings) until you finish or stop the stream. The time shows on the picture |
| **Stop** | Turns off the phone's camera and microphone. Closing the dashboard does too |
| **…** | Renames or removes a phone |
| **Take over** | Moves a stream here from another browser. One browser can watch a phone at a time |

The theme choice is remembered in each browser. The app has its own switch.

## Recordings

![The recordings library](assets/recordings.png)

Everything you record is kept on your server under **Recordings**, grouped by day. Open one to play it, jump around by clicking the waveform or rename it. The bin icon deletes a recording, after asking first. **Download** saves the video, or just the sound. On phones and some computers, **Share** passes either one to another app.

Recording happens in the browser you are watching from, which sends it to the server every 2 seconds. If the tab closes, you keep what was recorded up to then. The server has no time limit and never deletes recordings itself. Video takes roughly 1 GB an hour. New recordings are refused when less than 500 MB of disk space is left.

### Transcripts with pocket-sync

1. In pocket-sync, open **Settings > Share from your phone** and choose **Create upload token**. It starts with `psk_`.
2. In PocketSentry, open **Recordings**, choose **Connect pocket-sync**, and enter its address and the token.
3. Open a recording and choose **Send to pocket-sync**. Only the sound is sent, with the recording's name and time. **Open it there** takes you to it.

If a proxy login protects pocket-sync, let `/api/upload` through. pocket-sync needs its own Gemini or OpenAI key to transcribe.

The token can only add recordings to pocket-sync. It is stored in PocketSentry's `./data` folder and never sent to the browser.

## Settings

Copy [`.env.example`](.env.example) to `.env` next to `docker-compose.yml`, edit it, then run `docker compose up -d` again. For example:

```bash
HOST_PORT=8001
PUBLIC_URL=https://sentry.example.com
```

| Setting | Default | What it does |
| --- | --- | --- |
| `HOST_PORT` | `8080` | Port you open in the browser. The port inside the container stays 8080. |
| `PUBLIC_URL` | none | Address your phones use. Fills in the server address when you add a device. |
| `COMPOSE_PROFILES`, `TURN_*` | none | Turn on and set up the [relay](#relay). |

Your account, paired phones and recordings are stored in `./data`. Back up that folder and keep it when you update.

## Access from outside your network

Put the server behind a reverse proxy with HTTPS, such as Caddy, Nginx or Pangolin, and set `PUBLIC_URL` to that address. The proxy has to pass WebSocket connections through.

- **Use HTTPS.** Over plain `http://`, others on the network can read passwords and phone keys.
- **Proxy login pages block phones.** If your proxy adds its own login, turn it off for this address, or bypass it for `/ws` and `/api/pair`.
- **Some mobile networks block direct streams.** Turn on the relay below if a phone shows as online but streams fail.

## Relay

Video normally goes straight from the phone to your browser. Some networks, mostly mobile and corporate ones, block that. The optional relay ([coturn](https://github.com/coturn/coturn)) passes the stream through your server instead, and is only used when a direct connection fails.

**1. Open ports.** On your router, forward these to the computer running PocketSentry:

| Port | Protocol |
| --- | --- |
| 3478 | UDP and TCP |
| 20160-20209 | UDP |

**2. Pick an address.** Use a DNS name that points to your home's public IP address, or the IP address itself. It can't go through a tunnel or proxy such as Pangolin or Cloudflare, because those don't carry this traffic.

**3. Turn it on** in `.env`, then run `docker compose up -d`:

```bash
COMPOSE_PROFILES=turn
TURN_HOST=turn.example.com
```

**4. Test it.** Turn off Wi-Fi on the phone and start a stream. `docker logs pocketsentry-turn` shows a session when the relay is used.

There is no password to manage. The server creates a secret, and gives each stream a temporary login. If your public IP address changes, run `docker restart pocketsentry-turn`.

People signed in to your dashboard, and paired phones, can use the relay to send UDP traffic to your local network. It needs this to reach phones there.

**No public IP address at home?** If your provider shares one address between customers (CGNAT), forwarding ports won't work. Run the relay on a rented server instead, with the same ports open there:

```bash
docker run -d --name pocketsentry-turn --restart unless-stopped \
  -p 3478:3478/udp -p 3478:3478/tcp -p 20160-20209:20160-20209/udp \
  coturn/coturn:4.9 --log-file=stdout '--external-ip=$(detect-external-ip)' \
  --realm=pocketsentry --fingerprint --use-auth-secret --static-auth-secret=YOUR_SECRET \
  --min-port=20160 --max-port=20209 --no-tls --no-dtls --no-tcp-relay \
  '--allowed-peer-ip=$(hostname -i)' --denied-peer-ip=10.0.0.0-10.255.255.255 \
  --denied-peer-ip=127.0.0.0-127.255.255.255 --denied-peer-ip=169.254.0.0-169.254.255.255 \
  --denied-peer-ip=172.16.0.0-172.31.255.255 --denied-peer-ip=192.168.0.0-192.168.255.255
```

Make the secret with `openssl rand -hex 32`. In the `.env` at home, set `TURN_HOST` to the rented server's address and `TURN_SECRET` to the same secret, and leave out `COMPOSE_PROFILES`.

## Updating

```bash
docker compose pull
docker compose up -d
```

Install the new APK on each phone. If Android refuses the update, the installed copy was signed with a different key: uninstall it, install the new one, and pair the phone again.

**From 0.1:** use the new `docker-compose.yml`, which adds the `./data` folder. `AUTH_TOKEN` is no longer used. Update the server and app together, create your account, then pair each phone.

## Troubleshooting

| Problem | What to try |
| --- | --- |
| The page doesn't load | Run `docker ps`. It should show `8080/tcp` on the right of the arrow, as in `0.0.0.0:8001->8080/tcp`. To change the port, set `HOST_PORT` and nothing else. |
| It loads on the server but not elsewhere | Use the server's IP address, not `localhost`, and check its firewall. |
| The phone can't pair | Open the server address in the phone's own browser. If that fails, the address is wrong or can't be reached. |
| "Request blocked: it came from another site" | Set `PUBLIC_URL` to the address in your browser. |
| The phone is online but the stream fails | Put the phone and browser on the same Wi-Fi. If that works, the other network is blocking direct streams: turn on the [relay](#relay). |
| The phone goes offline when idle | Tap **Battery settings** in the app. |
| The phone is offline after a restart or app update | Unlock it and tap the **Tap to resume monitoring** notification. Android 11 and newer need that tap before an app can use the camera and microphone. |

**Forgot the password?** This gives you a new setup code and keeps your paired phones:

```bash
docker exec pocketsentry-server node reset-login.js
docker restart pocketsentry-server
docker logs --tail 20 pocketsentry-server
```

## How it works

```mermaid
flowchart LR
    Browser["Dashboard (browser)"] <-- "Commands and call setup" --> Server["Your server (Node.js)"]
    Server <-- "Commands and call setup" --> Phone["Android app"]
    Phone -- "Encrypted video and audio (WebRTC)" --> Browser
```

The server handles logins, pairing and connecting the two sides. Video and audio don't pass through it unless you turn on the [relay](#relay) and a direct connection fails. The browser and phone use Google's public STUN server to find a route to each other.

## Development

- `server/`: Node.js server and dashboard (`public/`). Accounts, phones and the list of recordings are kept in SQLite. `recordings.js` prepares files with ffmpeg, and `pocketsync.js` sends sound to pocket-sync.
- `android/`: Kotlin app. `MonitorService` runs in the foreground, `SignalingClient` talks to the server, and `WebRtcClient` streams.
- `assets/`: logo and README images.

Run the server without Docker (Node.js 22.13 or newer, and ffmpeg for recordings):

```bash
cd server
npm install
npm test
npm start
```

It also reads `PORT`, `DATA_DIR` and `TRUST_PROXY`. `TRUST_PROXY` lists the proxies whose forwarded headers are believed, which by default is any private address.

To build the app, open `android/` in Android Studio, or run `gradle assembleDebug` there with Gradle 8.10 and JDK 17. `gradle testDebugUnitTest` tests its screens and saves pictures of them in `app/build/screens`.

### Signing key

Android only installs an update signed with the same key as the installed app. Create the key once:

```bash
docker run --rm -it -v "$PWD:/key" -w /key eclipse-temurin:17 \
  keytool -genkeypair -keystore pocketsentry.jks -alias pocketsentry \
  -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=PocketSentry"
sudo base64 -w0 pocketsentry.jks
```

Then add two repository secrets on GitHub, under **Settings > Secrets and variables > Actions**:

| Secret | Value |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | The long line that `base64` printed |
| `ANDROID_KEYSTORE_PASSWORD` | The password you chose |

Back up `pocketsentry.jks` and its password somewhere safe, and never commit them. If you lose either one, every phone has to be uninstalled and paired again. Without these secrets, builds from `main` use a temporary key, and numbered releases stop with an error.

## License

Copyright © 2026 Michael Strasser. All rights reserved. The source code is published for viewing only: it may not be used, copied, modified, hosted or redistributed without written permission. See [LICENSE](LICENSE).

The bundled Instrument Sans and JetBrains Mono fonts are under the SIL Open Font License. Their license files are in `server/public/fonts/` and `android/app/src/main/assets/licenses/`.

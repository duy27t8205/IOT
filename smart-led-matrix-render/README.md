# Smart LED Matrix – Render + MQTT

## 1. Files

- `index.html`: Smart LED Matrix web interface.
- `server.js`: Express backend and MQTT client.
- `package.json`: Node.js dependencies and start command.
- `.env.example`: sample environment variables. Do not upload real passwords here.

## 2. Run locally

Install Node.js 20 or newer, then open a terminal in this folder:

```bash
npm install
npm start
```

Open `http://localhost:3000`.

Without MQTT environment variables the server runs in DEMO mode. The website can call the backend, and the backend logs incoming commands, but commands are not sent to an ESP32.

Health check: `http://localhost:3000/api/health`

## 3. Deploy to Render

1. Upload all files in this folder to the root of a GitHub repository.
2. In Render choose **New → Web Service** and connect that repository.
3. Set:
   - Runtime: `Node`
   - Build Command: `npm install`
   - Start Command: `npm start`
4. Deploy. The app listens on Render's `PORT` environment variable and binds to `0.0.0.0`.
5. Open the generated `https://....onrender.com` URL.
6. To connect HiveMQ, open the service's **Environment** settings and add the variables below, then redeploy/restart.

## 4. Render environment variables for HiveMQ Cloud

| Key | Value |
|---|---|
| `MQTT_HOST` | Hostname copied from your HiveMQ Cloud cluster; do not include `mqtts://` |
| `MQTT_PORT` | `8883` |
| `MQTT_TLS` | `true` |
| `MQTT_USERNAME` | Your HiveMQ Cloud username |
| `MQTT_PASSWORD` | Your HiveMQ Cloud password |
| `MQTT_TOPIC_CONTROL` | `smart-led-matrix/esp32/control` |
| `MQTT_TOPIC_TELEMETRY` | `smart-led-matrix/esp32/telemetry` |
| `MQTT_TOPIC_STATUS` | `smart-led-matrix/esp32/status` |

Keep the username/password only in Render Environment Variables. Never put them in `index.html`, GitHub, or firmware source shared publicly.

You can alternatively set `MQTT_URL` to a complete broker URL such as `mqtts://your-host:8883`, and still set `MQTT_USERNAME` / `MQTT_PASSWORD` separately.

## 5. MQTT message contract

The backend publishes website commands as JSON to:

`smart-led-matrix/esp32/control`

Example command:

```json
{
  "action": "set_brightness",
  "mode": "sensor",
  "textEnabled": true,
  "text": "Chao mung den voi he thong IoT",
  "speed": 55,
  "brightness": 70,
  "ledOn": true,
  "timestamp": "2026-12-07T12:00:00.000Z"
}
```

The ESP32 firmware must subscribe to the control topic and parse this JSON. It should publish DHT readings as JSON to the telemetry topic, for example:

```json
{"temperature":28.5,"humidity":65}
```

The firmware should periodically publish telemetry (recommended interval: 2–10 seconds). The website considers the ESP32 offline when no MQTT messages arrive for 60 seconds.

The ESP32 can publish `online` or `offline` as plain text to the status topic, or JSON such as `{"online":true}`.

The backend accepts short sensor keys too: `{"t":28.5,"h":65}`.

**Important:** the topic names and JSON structure must match the ESP32 firmware. If your firmware already uses different names, change the matching `MQTT_TOPIC_*` values in Render.

## 6. API endpoints

- `GET /api/health`: backend health check.
- `GET /api/status`: MQTT connection and ESP32 online status.
- `GET /api/data`: latest DHT11 values received by MQTT.
- `POST /api/control`: receive a website command and publish it to MQTT.

Without MQTT settings, `/api/control` returns a successful DEMO response and logs the command; this does not mean the ESP32 received it.

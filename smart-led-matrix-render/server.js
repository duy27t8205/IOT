'use strict';

const express = require('express');
const mqtt = require('mqtt');
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.disable('x-powered-by');
app.use(express.json({ limit: '16kb' }));

// -----------------------------------------------------------------------------
// MQTT configuration
// HiveMQ Cloud normally uses MQTT over TLS on port 8883.
// Keep broker credentials in Render Environment Variables, never in index.html.
// -----------------------------------------------------------------------------
const mqttHost = (process.env.MQTT_HOST || '').trim();
const mqttTls = String(process.env.MQTT_TLS ?? 'true').toLowerCase() !== 'false';
const mqttPort = Number(process.env.MQTT_PORT) || (mqttTls ? 8883 : 1883);
const mqttUrl = (process.env.MQTT_URL || '').trim() ||
  (mqttHost ? `${mqttTls ? 'mqtts' : 'mqtt'}://${mqttHost}:${mqttPort}` : '');

const MQTT_USERNAME = process.env.MQTT_USERNAME || '';
const MQTT_PASSWORD = process.env.MQTT_PASSWORD || '';

const TOPICS = {
  control: process.env.MQTT_TOPIC_CONTROL || 'smart-led-matrix/esp32/control',
  telemetry: process.env.MQTT_TOPIC_TELEMETRY || 'smart-led-matrix/esp32/telemetry',
  status: process.env.MQTT_TOPIC_STATUS || 'smart-led-matrix/esp32/status'
};

let mqttClient = null;
let brokerConnected = false;
let lastMessageAt = null;
let deviceReportedOnline = null;
let sensorData = {
  temperature: null,
  humidity: null,
  lastUpdated: null
};
let lastCommand = null;
let ledOn = false;
let displayRunning = false;

function safeJsonParse(text) {
  try {
    return JSON.parse(text);
  } catch (_) {
    return null;
  }
}

function getDeviceOnline() {
  if (!brokerConnected || deviceReportedOnline === false || !lastMessageAt) {
    return false;
  }
  // Consider the ESP32 offline if it has not published anything for 60 seconds.
  return Date.now() - lastMessageAt < 60_000;
}

function handleMqttMessage(topic, buffer) {
  const raw = buffer.toString('utf8').trim();
  const message = safeJsonParse(raw);
  lastMessageAt = Date.now();

  if (topic === TOPICS.status) {
    if (message && typeof message === 'object') {
      if (typeof message.online === 'boolean') {
        deviceReportedOnline = message.online;
      } else if (typeof message.status === 'string') {
        deviceReportedOnline = ['online', 'connected', 'ready'].includes(message.status.toLowerCase());
      }
    } else {
      deviceReportedOnline = ['online', 'connected', 'ready', '1', 'true'].includes(raw.toLowerCase());
    }
    console.log(`[MQTT] ESP32 status: ${deviceReportedOnline ? 'online' : 'offline'}`);
    return;
  }

  if (topic === TOPICS.telemetry) {
    if (!message || typeof message !== 'object') {
      console.warn('[MQTT] Telemetry is not valid JSON; expected a JSON object.');
      return;
    }

    const temperature = Number(message.temperature ?? message.temp ?? message.t);
    const humidity = Number(message.humidity ?? message.h ?? message.hum);

    if (Number.isFinite(temperature)) sensorData.temperature = temperature;
    if (Number.isFinite(humidity)) sensorData.humidity = humidity;
    sensorData.lastUpdated = new Date().toISOString();
    deviceReportedOnline = true;

    if (typeof message.ledOn === 'boolean') ledOn = message.ledOn;
    console.log('[MQTT] Received telemetry:', JSON.stringify(sensorData));
  }
}

if (mqttUrl) {
  console.log(`[MQTT] Connecting to ${mqttUrl.replace(/:\/\/.*@/, '://***@')} ...`);
  mqttClient = mqtt.connect(mqttUrl, {
    username: MQTT_USERNAME || undefined,
    password: MQTT_PASSWORD || undefined,
    clientId: `smart-led-web-${crypto.randomBytes(5).toString('hex')}`,
    clean: true,
    connectTimeout: 15_000,
    reconnectPeriod: 5_000,
    keepalive: 30,
    // mqtts:// uses TLS certificate verification by default.
    rejectUnauthorized: true
  });

  mqttClient.on('connect', () => {
    brokerConnected = true;
    console.log('[MQTT] Connected to broker. Subscribing to telemetry and status topics.');
    mqttClient.subscribe([TOPICS.telemetry, TOPICS.status], { qos: 1 }, (error) => {
      if (error) console.error('[MQTT] Subscribe error:', error.message);
      else console.log('[MQTT] Subscribed:', TOPICS.telemetry, TOPICS.status);
    });
  });

  mqttClient.on('reconnect', () => {
    brokerConnected = false;
    console.log('[MQTT] Reconnecting ...');
  });

  mqttClient.on('close', () => {
    brokerConnected = false;
    console.log('[MQTT] Connection closed.');
  });

  mqttClient.on('offline', () => {
    brokerConnected = false;
    console.log('[MQTT] Client is offline.');
  });

  mqttClient.on('error', (error) => {
    brokerConnected = false;
    console.error('[MQTT] Error:', error.message);
  });

  mqttClient.on('message', handleMqttMessage);
} else {
  console.log('[MQTT] MQTT_HOST / MQTT_URL is not configured. Running in DEMO mode.');
}

// -----------------------------------------------------------------------------
// Web pages and API
// -----------------------------------------------------------------------------
app.get('/', (_req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'smart-led-matrix-backend' });
});

app.get('/api/status', (_req, res) => {
  res.json({
    ok: true,
    demoMode: !mqttUrl,
    mqttConfigured: Boolean(mqttUrl),
    brokerConnected,
    esp32Online: getDeviceOnline(),
    ledOn,
    displayRunning,
    lastSeen: lastMessageAt ? new Date(lastMessageAt).toISOString() : null,
    lastCommand,
    topics: TOPICS
  });
});

app.get('/api/data', (_req, res) => {
  res.json({ ok: true, ...sensorData });
});

const allowedActions = new Set([
  'set_mode',
  'set_text_enabled',
  'set_text',
  'set_speed',
  'set_brightness',
  'led_off',
  'start_display',
  'pause_display'
]);

app.post('/api/control', (req, res) => {
  const payload = req.body;

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return res.status(400).json({ ok: false, message: 'Request body phải là JSON object.' });
  }
  if (!allowedActions.has(payload.action)) {
    return res.status(400).json({ ok: false, message: 'Action không hợp lệ.' });
  }
  if (payload.text !== undefined && (typeof payload.text !== 'string' || payload.text.length > 100)) {
    return res.status(400).json({ ok: false, message: 'Văn bản phải là chuỗi tối đa 100 ký tự.' });
  }
  if (payload.mode !== undefined && !['sensor', 'gold', 'clock'].includes(payload.mode)) {
    return res.status(400).json({ ok: false, message: 'Chế độ hiển thị không hợp lệ.' });
  }

  const command = {
    ...payload,
    receivedAt: new Date().toISOString()
  };
  lastCommand = command;

  if (payload.action === 'led_off') {
    ledOn = false;
    displayRunning = false;
  } else if (payload.action === 'start_display') {
    ledOn = true;
    displayRunning = true;
  } else if (payload.action === 'pause_display') {
    displayRunning = false;
  } else if (typeof payload.ledOn === 'boolean') {
    ledOn = payload.ledOn;
  }

  // Allow UI/backend testing before HiveMQ credentials are configured.
  if (!mqttUrl) {
    console.log('[DEMO] Command received (not published to MQTT):', JSON.stringify(command));
    return res.json({
      ok: true,
      demoMode: true,
      published: false,
      message: 'Backend đã nhận lệnh. MQTT chưa được cấu hình nên lệnh chưa gửi đến ESP32.'
    });
  }

  if (!mqttClient || !brokerConnected) {
    return res.status(503).json({
      ok: false,
      demoMode: false,
      message: 'Backend chưa kết nối được MQTT broker. Kiểm tra thông tin HiveMQ trên Render.'
    });
  }

  mqttClient.publish(TOPICS.control, JSON.stringify(command), { qos: 1, retain: false }, (error) => {
    if (error) {
      console.error('[MQTT] Publish error:', error.message);
      return res.status(502).json({ ok: false, message: 'Không gửi được lệnh đến MQTT broker.' });
    }
    console.log(`[MQTT] Published command to ${TOPICS.control}: ${payload.action}`);
    return res.json({
      ok: true,
      demoMode: false,
      published: true,
      topic: TOPICS.control,
      message: 'Đã gửi lệnh đến MQTT broker.'
    });
  });
});

app.use((err, _req, res, _next) => {
  console.error('[HTTP] Error:', err.message);
  res.status(400).json({ ok: false, message: 'Dữ liệu gửi lên không hợp lệ.' });
});

const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`Smart LED Matrix server listening on port ${PORT}`);
});

function shutdown() {
  console.log('Shutting down Smart LED Matrix server ...');
  if (mqttClient) mqttClient.end(true);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5_000).unref();
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

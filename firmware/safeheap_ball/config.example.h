#pragma once

// ---------------------------------------------------------------------------
// Copy this file to config.h in the same folder, then edit per ball.
// config.h is ignored by git so Wi-Fi passwords do not get committed.
// ---------------------------------------------------------------------------

// Your Wi-Fi. The ESP32 only supports 2.4 GHz networks.
#define WIFI_SSID "your-wifi-name"
#define WIFI_PASSWORD "your-wifi-password"

// Where the API runs, as seen from the ESP32.
// Laptop on the same Wi-Fi: use the laptop's LAN IP, NOT 127.0.0.1.
//   Windows: run `ipconfig` and read "IPv4 Address" (e.g. 192.168.1.20)
//   Then this becomes "http://192.168.1.20:8080"
// Hosted demo: "https://safeheap.onrender.com"
#define API_BASE "http://192.168.1.20:8080"

// Demo batch on your laptop (no token needed locally).
// Hosted demo: set API_TOKEN to the server's SAFEHEAP_INGEST_TOKEN and keep
// USE_GATEWAY_TOKEN false.
// Customer batch: set USE_GATEWAY_TOKEN true and API_TOKEN to the per-hub
// credential returned by POST /api/admin/gateways.
#define BATCH_ID "POLLACHI-2026-11-B04"
#define HUB_ID "BALL-A"
#define NODE_ID "DEV-A1-1"
#define SLOT_ID "A1-1"
#define API_TOKEN ""
#define USE_GATEWAY_TOKEN false

// ---------------------------------------------------------------------------
// Sensor: pick exactly one.
// ---------------------------------------------------------------------------
#define SENSOR_SHT30 1
#define SENSOR_DHT22 2
#define SENSOR_KIND SENSOR_SHT30

// SHT30 over I2C. Use your board's default I2C pins:
//   classic ESP32: SDA 21, SCL 22
//   ESP32-C3:      SDA 8,  SCL 9
#define SHT30_I2C_ADDRESS 0x44
#define I2C_SDA 21
#define I2C_SCL 22

// DHT22 on a data pin. Most DHT22 modules already include the pull-up resistor.
#define DHT22_PIN 4
#define DHT22_TYPE DHT22

// ---------------------------------------------------------------------------
// Timing. 5 s is for a live demo. The API keeps 200 reports per ball, so at
// 5 s the sparkline and CSV cover about 16 minutes. For a real yard, 15 min
// (900000) is the intended cadence.
// ---------------------------------------------------------------------------
#define UPLOAD_INTERVAL_MS 5000
#define HEARTBEAT_INTERVAL_MS 60000

// Readings kept in RAM while the Wi-Fi or API is down (5 s each = 1 minute).
#define MAX_PENDING 12

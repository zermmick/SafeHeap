/*
 * SafeHeap ball firmware — ESP32 + SHT30 or DHT22.
 *
 * One ball = this board + one sensor + your Wi-Fi. It posts one reading every
 * 5 seconds straight to the SafeHeap API, so no separate hub is needed for the
 * demo. The real product puts a hub between the balls and the internet; this
 * sketch is the simplest honest version of "real hardware → website".
 *
 * It reports temperature and relative humidity only. It deliberately sends no
 * moisture value and riskLevel "UNKNOWN", because SHT30/DHT22 do not measure
 * copra moisture; the site will show the ball as heard and waiting for
 * moisture. Never invent a moisture number here.
 *
 * Setup: copy config.example.h to config.h, edit it, flash, open Serial
 * Monitor at 115200. See ../README.md for wiring and library installs.
 */

#include <Arduino.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <time.h>
#include <sys/time.h>

#include "config.h"

#define FIRMWARE_VERSION "safeheap-ball-1.0.0"
#define HTTP_TIMEOUT_MS 5000
#define SEND_GAP_MS 300
#define RETRY_BACKOFF_MS 5000
#define AUTH_BACKOFF_MS 30000

#if SENSOR_KIND == SENSOR_SHT30
#include <Wire.h>
#include <Adafruit_SHT31.h>
Adafruit_SHT31 sht30 = Adafruit_SHT31();
#elif SENSOR_KIND == SENSOR_DHT22
#include <DHT.h>
DHT dht22(DHT22_PIN, DHT22_TYPE);
#else
#error "Set SENSOR_KIND to SENSOR_SHT30 or SENSOR_DHT22 in config.h"
#endif

struct PendingReading {
  uint64_t seq;
  int64_t capturedAtMs;
  float temperatureC;
  float humidityPct;
  bool hasTime;
};

PendingReading queue[MAX_PENDING];
size_t queueHead = 0;
size_t queueCount = 0;
uint64_t nextSeq = 1;
char bootId[17];

uint32_t lastSampleMs = 0;
uint32_t lastSendAttemptMs = 0;
uint32_t lastHeartbeatMs = 0;
uint32_t lastWifiAttemptMs = 0;
uint32_t backoffUntilMs = 0;
bool timeSynced = false;

void ensureWiFi() {
  if (WiFi.status() == WL_CONNECTED) return;
  uint32_t now = millis();
  if (now - lastWifiAttemptMs < 5000) return;
  lastWifiAttemptMs = now;
  Serial.println("[wifi] connecting...");
  WiFi.disconnect();
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
}

void syncTime() {
  static bool configured = false;
  if (!configured) {
    // UTC seconds. Without this the API cannot place readings in time order.
    configTime(0, 0, "pool.ntp.org", "time.google.com");
    configured = true;
  }
  if (time(nullptr) > 1700000000) {
    if (!timeSynced) Serial.println("[time] synced");
    timeSynced = true;
  }
}

int64_t epochMs() {
  if (!timeSynced) return 0;
  struct timeval tv;
  gettimeofday(&tv, nullptr);
  return (int64_t)tv.tv_sec * 1000 + tv.tv_usec / 1000;
}

bool readSensor(float &temperatureC, float &humidityPct) {
#if SENSOR_KIND == SENSOR_SHT30
  temperatureC = sht30.readTemperature();
  humidityPct = sht30.readHumidity();
#else
  temperatureC = dht22.readTemperature();
  humidityPct = dht22.readHumidity();
#endif
  if (isnan(temperatureC) || isnan(humidityPct)) return false;
  if (temperatureC < -40 || temperatureC > 125) return false;
  if (humidityPct < 0 || humidityPct > 100) return false;
  return true;
}

void enqueue(float temperatureC, float humidityPct) {
  if (queueCount == MAX_PENDING) {
    // Offline for longer than the buffer: drop the oldest, keep the newest.
    queueHead = (queueHead + 1) % MAX_PENDING;
    queueCount--;
    Serial.println("[queue] full, dropped the oldest reading");
  }
  PendingReading &r = queue[(queueHead + queueCount) % MAX_PENDING];
  r.seq = nextSeq++;
  r.capturedAtMs = epochMs();
  r.hasTime = r.capturedAtMs > 0;
  r.temperatureC = temperatureC;
  r.humidityPct = humidityPct;
  queueCount++;
}

void sample() {
  float temperatureC = 0;
  float humidityPct = 0;
  if (!readSensor(temperatureC, humidityPct)) {
    Serial.println("[sensor] read failed; skipping this sample");
    return;
  }
  enqueue(temperatureC, humidityPct);
  Serial.printf("[sensor] %.1f C, %.1f %%RH, queued seq %llu\n", temperatureC,
                humidityPct, (unsigned long long)nextSeq - 1);
}

int postJson(const char *path, const String &body, bool gatewayAuth) {
  String url = String(API_BASE) + path;
  HTTPClient http;
  http.setConnectTimeout(HTTP_TIMEOUT_MS);
  http.setTimeout(HTTP_TIMEOUT_MS);
  http.setReuse(false);

  // Local demos use http:// on your LAN. Hosted uses https://; setInsecure()
  // skips certificate checks so the demo is easy to start. For anything real,
  // pin the API's CA certificate instead of trusting every certificate.
  WiFiClient plain;
  WiFiClientSecure secure;
  bool started;
  if (url.startsWith("https://")) {
    secure.setInsecure();
    started = http.begin(secure, url);
  } else {
    started = http.begin(plain, url);
  }
  if (!started) {
    Serial.println("[http] could not start the request");
    return -1;
  }

  http.addHeader("Content-Type", "application/json");
  if (strlen(API_TOKEN) > 0) {
    http.addHeader(gatewayAuth ? "x-safeheap-gateway-token" : "x-safeheap-token", API_TOKEN);
  }

  int code = http.POST(body);
  String response = http.getString();
  http.end();
  Serial.printf("[http] %s -> %d %s\n", path, code, response.substring(0, 180).c_str());
  return code;
}

void dropOldest() {
  if (queueCount == 0) return;
  queueHead = (queueHead + 1) % MAX_PENDING;
  queueCount--;
}

void sendOldest() {
  if (queueCount == 0) return;
  PendingReading &r = queue[queueHead];

  JsonDocument doc;
  doc["schemaVersion"] = 2;
  doc["batchId"] = BATCH_ID;
  doc["hubId"] = HUB_ID;
  doc["hubBootId"] = bootId;

  JsonObject gateway = doc["gateway"].to<JsonObject>();
  // The hub's receipt time is separate from sensor capture time. If NTP has
  // not synced yet this is 0 and the reading is stored without a good time.
  int64_t receivedAt = epochMs();
  gateway["receivedAtEpochMs"] = receivedAt;
  gateway["firmwareVersion"] = FIRMWARE_VERSION;
  gateway["wifiOnline"] = WiFi.status() == WL_CONNECTED;
  gateway["storageHealthy"] = true;
  gateway["queueDepth"] = (int)queueCount;

  JsonArray snapshots = doc["snapshots"].to<JsonArray>();
  JsonObject snapshot = snapshots.add<JsonObject>();
  snapshot["nodeId"] = NODE_ID;
  if (strlen(SLOT_ID) > 0) snapshot["slotId"] = SLOT_ID;
  snapshot["seq"] = r.seq;
  snapshot["bootId"] = bootId;
  if (r.hasTime) snapshot["capturedAtEpochMs"] = r.capturedAtMs;
  snapshot["timestampQuality"] = r.hasTime ? "SYNCED" : "UNSYNCED";
  snapshot["temperatureC"] = r.temperatureC;
  snapshot["humidityPct"] = r.humidityPct;
  snapshot["rssiDbm"] = WiFi.RSSI();
  snapshot["firmwareVersion"] = FIRMWARE_VERSION;
  snapshot["qualityFlags"].add("TEMP_RH_ONLY");
  // No moisture and no calibrated risk: say so instead of guessing.
  snapshot["riskLevel"] = "UNKNOWN";

  String body;
  serializeJson(doc, body);
  int code = postJson("/api/ingest", body, USE_GATEWAY_TOKEN);

  if (code == 202) {
    dropOldest();
    return;
  }
  if (code == 400) {
    // The payload broke the contract. Retrying it unchanged cannot help.
    Serial.println("[http] 400: dropping this reading, check the field rules");
    dropOldest();
    return;
  }
  if (code == 401 || code == 403) {
    Serial.println("[http] credential or registration problem; backing off 30 s");
    backoffUntilMs = millis() + AUTH_BACKOFF_MS;
    return;
  }
  // Network error or 5xx: keep the reading and retry later.
  backoffUntilMs = millis() + RETRY_BACKOFF_MS;
}

void sendHeartbeat() {
#if USE_GATEWAY_TOKEN
  JsonDocument doc;
  doc["hubId"] = HUB_ID;
  doc["firmwareVersion"] = FIRMWARE_VERSION;
  doc["queueDepth"] = (int)queueCount;
  String body;
  serializeJson(doc, body);
  postJson("/api/gateway/heartbeat", body, true);
#endif
}

void setup() {
  Serial.begin(115200);
  delay(500);
  Serial.println();
  Serial.println("SafeHeap ball starting");

  snprintf(bootId, sizeof(bootId), "%08lx", (unsigned long)esp_random());
  Serial.printf("[boot] id %s, node %s, slot %s\n", bootId, NODE_ID, SLOT_ID);

  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  Serial.print("[wifi] waiting");
  unsigned long started = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - started < 20000) {
    delay(300);
    Serial.print(".");
  }
  Serial.println();
  if (WiFi.status() == WL_CONNECTED) {
    Serial.print("[wifi] connected, IP ");
    Serial.println(WiFi.localIP());
  } else {
    Serial.println("[wifi] not connected yet; will keep retrying");
  }

#if SENSOR_KIND == SENSOR_SHT30
  Wire.begin(I2C_SDA, I2C_SCL);
  if (!sht30.begin(SHT30_I2C_ADDRESS)) {
    Serial.println("[sensor] SHT30 not found. Check wiring and the I2C address (0x44/0x45).");
  } else {
    Serial.println("[sensor] SHT30 ready");
  }
#else
  dht22.begin();
  Serial.println("[sensor] DHT22 ready (first read may take 2 s)");
#endif

  configTime(0, 0, "pool.ntp.org", "time.google.com");
  lastSampleMs = millis();
  lastHeartbeatMs = millis();
}

void loop() {
  ensureWiFi();
  if (WiFi.status() == WL_CONNECTED) syncTime();

  uint32_t now = millis();
  if (now - lastSampleMs >= UPLOAD_INTERVAL_MS) {
    lastSampleMs = now;
    sample();
  }

  if (queueCount > 0 && WiFi.status() == WL_CONNECTED && now >= backoffUntilMs &&
      now - lastSendAttemptMs >= SEND_GAP_MS) {
    lastSendAttemptMs = now;
    sendOldest();
  }

#if USE_GATEWAY_TOKEN
  if (now - lastHeartbeatMs >= HEARTBEAT_INTERVAL_MS) {
    lastHeartbeatMs = now;
    sendHeartbeat();
  }
#endif

  delay(20);
}

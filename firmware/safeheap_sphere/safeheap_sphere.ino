/*
 * SafeHeap sphere firmware — ESP32-WROOM-32 + SHT4x + 4 copper pads.
 *
 * This is the reference implementation of the locked field brief:
 *   sphere -> ESP-NOW 24-byte frame -> hub -> microSD / serial bridge -> API.
 *
 * There is NO Wi-Fi HTTP call in this sketch. The sphere stays on ESP-NOW
 * channel 1 so the hub's radio never has to time-share with venue Wi-Fi.
 *
 * Auto-pairing: every sphere flashes the same image. On boot it broadcasts a
 * HELLO; the hub answers with an ACK, and the sphere stores the hub's MAC in
 * NVS. No MAC address is ever typed into the firmware.
 *
 * Libraries: Adafruit SHT4x, Adafruit Unified Sensor. ESP-NOW, Preferences,
 * Wire and the SD driver are part of the ESP32 Arduino core (3.x).
 *
 * Hardware notes:
 *   SHT4x  SDA=21 SCL=22 3V3/GND
 *   Pads   GPIO 32, 33, 27, 13 (touchRead; WROOM-32 downward polarity)
 *   Find-me LED GPIO 4 (active high, through a resistor)
 *
 * The moisture model is the same Kelvin-verified Modified Henderson isotherm
 * used by the dashboard. Touch readings are not laboratory measurements: the
 * air-gap rejection and pad constants must be calibrated on the actual ball.
 */

#include <Arduino.h>
#include <WiFi.h>
#include <esp_now.h>
#include <esp_wifi.h>
#include <esp_sleep.h>
#include <Preferences.h>
#include <Wire.h>
#include <Adafruit_SHT4x.h>
#include <cmath>

// ---------------------------------------------------------------------------
// Build configuration
// ---------------------------------------------------------------------------

#define FIRMWARE_VERSION 1
#define YARD_GROUP 0x53484F50UL  // "SHOP"; set the same value on the hub
#define DEMO_MODE 1              // 1 = stay awake for stage commands
#define SAMPLE_INTERVAL_MS 10000UL
#define DEEP_SLEEP_SECONDS (30UL * 60UL)
#define LISTEN_WINDOW_MS 1500UL
#define FIND_ME_HOLD_MS 10000UL

#define PAD_PIN_1 32
#define PAD_PIN_2 33
#define PAD_PIN_3 27
#define PAD_PIN_4 13
#define FIND_ME_LED 4

// Calibrate these on the real ball: raw touch value in air and through a wet
// pad. WROOM-32 touch counts fall when a finger/water is present.
#define PAD_AIR_RAW 80
#define PAD_WET_RAW 20
#define PAD_AIR_GAP 0.08f

// Copra thresholds, wet basis.
#define RISK_WB 12.0f
#define CRITICAL_WB 16.0f
#define RISK_TEMP_C 28.0f

// Modified Henderson isotherm constants from the locked model.
const float ISO_A = 3.242e-4f;
const float ISO_B = 200.0f;
const float ISO_C = 0.9004f;

// ---------------------------------------------------------------------------
// Wire format: exactly 24 bytes. Keep this layout in sync with the hub.
// ---------------------------------------------------------------------------

struct __attribute__((packed)) SphereFrame {
  uint8_t version;       // FIRMWARE_VERSION
  char nodeId[8];        // "SH-8B33", NUL padded
  uint8_t seq;           // wraps at 255
  int16_t tempCenti;     // 29.90 C -> 2990
  uint16_t rhPermille;   // 86.4 % -> 864
  uint16_t moistureCenti;// 13.90 % wb -> 1390
  uint8_t padMask;       // bit 0..3 = pad 1..4 active
  uint8_t risk;          // 0 NORMAL, 1 RISK, 2 CRITICAL
  uint8_t flags;         // bit 0 = find-me active
  uint8_t reserved[5];
};
static_assert(sizeof(SphereFrame) == 24, "the locked ESP-NOW frame is 24 bytes");

struct __attribute__((packed)) HelloFrame {
  uint32_t magic;        // 0x53484550 "SHEP"
  uint8_t type;          // 1 HELLO
  uint8_t version;
  char nodeId[8];
  uint32_t yardGroup;
};

struct __attribute__((packed)) AckFrame {
  uint32_t magic;
  uint8_t type;          // 2 ACK
  uint8_t version;
  uint32_t yardGroup;
};

struct __attribute__((packed)) CommandFrame {
  uint32_t magic;
  uint8_t type;          // 3 COMMAND
  uint8_t version;
  uint8_t command;       // 1 PING, 2 STOP_PING, 3 TOTEM_GREEN/YELLOW/RED
  uint8_t value;
  char target[8];
};

struct __attribute__((packed)) MeshBeacon {
  uint32_t magic;
  uint8_t type;          // 4 MESH_BEACON
  uint8_t version;
  uint16_t round;
  uint16_t slotCount;
  uint16_t slotMs;
};

struct __attribute__((packed)) MeshProbe {
  uint32_t magic;
  uint8_t type;          // 5 MESH_PROBE
  uint8_t version;
  char nodeId[8];
  uint16_t round;
};

struct __attribute__((packed)) MeshReportHeader {
  uint32_t magic;
  uint8_t type;          // 6 MESH_REPORT
  char nodeId[8];
  uint16_t round;
  uint8_t count;
  uint8_t reserved;
};

struct __attribute__((packed)) MeshReportEntry {
  char label[8];
  int8_t rssi;
  uint8_t bore;
};

const uint32_t MAGIC = 0x53484550UL;  // "SHEP"
const uint8_t TYPE_HELLO = 1;
const uint8_t TYPE_ACK = 2;
const uint8_t TYPE_COMMAND = 3;
const uint8_t TYPE_MESH_BEACON = 4;
const uint8_t TYPE_MESH_PROBE = 5;
const uint8_t TYPE_MESH_REPORT = 6;

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

Adafruit_SHT4x sht4;
Preferences prefs;
uint8_t broadcastMac[6] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};
uint8_t hubMac[6] = {0, 0, 0, 0, 0, 0};
bool hubPaired = false;
char nodeId[8] = "SH-0000";
uint8_t sequence = 0;
uint8_t findMeUntil = 0;
uint32_t findMeOffAt = 0;

bool meshActive = false;
uint16_t meshRound = 0;
uint16_t meshSlotCount = 0;
uint16_t meshSlotMs = 0;
uint32_t meshProbeAt = 0;
uint32_t meshReportAt = 0;
int8_t meshHubRssi = 0;
uint8_t meshPeerCount = 0;
MeshReportEntry meshPeers[6];

void addPeerIfMissing(const uint8_t *mac) {
  if (esp_now_is_peer_exist(mac)) return;
  esp_now_peer_info_t peer = {};
  memcpy(peer.peer_addr, mac, 6);
  peer.channel = 1;
  peer.encrypt = false;
  if (esp_now_add_peer(&peer) != ESP_OK) {
    Serial.println("[WARN] esp_now_add_peer failed");
  }
}

void saveHubMac() {
  prefs.begin("safeheap", false);
  prefs.putBytes("hub_mac", hubMac, 6);
  prefs.putUChar("seq", sequence);
  prefs.end();
}

void buildNodeId() {
  uint64_t chip = ESP.getEfuseMac();
  snprintf(nodeId, sizeof(nodeId), "SH-%04X", (uint16_t)(chip >> 32));
}

// ---------------------------------------------------------------------------
// ESP-NOW
// ---------------------------------------------------------------------------

void onSent(const uint8_t *mac, esp_now_send_status_t status) {
  (void)mac;
  if (status != ESP_NOW_SEND_SUCCESS) {
    Serial.println("[WARN] ESP-NOW send did not reach the hub");
  }
}

void handleCommand(const uint8_t *data, int len) {
  if (len < (int)sizeof(CommandFrame)) return;
  CommandFrame command;
  memcpy(&command, data, sizeof(command));
  if (command.magic != MAGIC || command.type != TYPE_COMMAND) return;
  if (command.target[0] != '\0' && strncmp(command.target, nodeId, sizeof(nodeId)) != 0) {
    return;
  }
  if (command.command == 1) {  // PING
    digitalWrite(FIND_ME_LED, HIGH);
    findMeOffAt = millis() + FIND_ME_HOLD_MS;
    findMeUntil = 1;
    Serial.println("[CMD] PING");
  } else if (command.command == 2) {  // STOP_PING
    digitalWrite(FIND_ME_LED, LOW);
    findMeUntil = 0;
    Serial.println("[CMD] STOP_PING");
  }
}

void startMeshRound(const uint8_t *data, int len, int8_t rssi) {
  if (len < (int)sizeof(MeshBeacon)) return;
  MeshBeacon beacon;
  memcpy(&beacon, data, sizeof(beacon));
  if (beacon.magic != MAGIC || beacon.type != TYPE_MESH_BEACON) return;
  if (beacon.round == meshRound) return;

  meshActive = true;
  meshRound = beacon.round;
  meshSlotCount = beacon.slotCount < 1 ? 1 : beacon.slotCount;
  meshSlotMs = beacon.slotMs < 40 ? 40 : beacon.slotMs;
  meshHubRssi = rssi;
  meshPeerCount = 0;

  // Deterministic slot from the node id; the hub does not need to know it.
  uint16_t slot = 0;
  for (size_t i = 0; i < sizeof(nodeId) && nodeId[i] != '\0'; i++) {
    slot = slot * 31u + (uint8_t)nodeId[i];
  }
  slot %= meshSlotCount;
  meshProbeAt = millis() + (uint32_t)slot * meshSlotMs + 1UL;
  meshReportAt = meshProbeAt + (uint32_t)meshSlotCount * meshSlotMs + 250UL;
  Serial.printf("[MESH] round %u slot %u/%u\n", meshRound, slot, meshSlotCount);
}

void recordPeer(const char *label, int8_t rssi) {
  if (label[0] == '\0' || strncmp(label, nodeId, sizeof(nodeId)) == 0) return;
  for (uint8_t i = 0; i < meshPeerCount; i++) {
    if (strncmp(meshPeers[i].label, label, sizeof(meshPeers[i].label)) == 0) {
      if (rssi > meshPeers[i].rssi) meshPeers[i].rssi = rssi;
      return;
    }
  }
  if (meshPeerCount >= (sizeof(meshPeers) / sizeof(meshPeers[0]))) return;
  strncpy(meshPeers[meshPeerCount].label, label, sizeof(meshPeers[meshPeerCount].label) - 1);
  meshPeers[meshPeerCount].label[sizeof(meshPeers[meshPeerCount].label) - 1] = '\0';
  meshPeers[meshPeerCount].rssi = rssi;
  meshPeers[meshPeerCount].bore = 0;
  meshPeerCount++;
}

#if ESP_ARDUINO_VERSION_MAJOR >= 3
void onDataRecv(const esp_now_recv_info_t *info, const uint8_t *data, int len) {
  const uint8_t *src = info->src_addr;
  int8_t rssi = info->rx_ctrl ? (int8_t)info->rx_ctrl->rssi : 0;
#else
void onDataRecv(const uint8_t *src, const uint8_t *data, int len) {
  int8_t rssi = 0;
#endif
  if (len < 2) return;
  uint8_t type = data[1];
  if (type == TYPE_ACK) {
    if (len < (int)sizeof(AckFrame)) return;
    AckFrame ack;
    memcpy(&ack, data, sizeof(ack));
    if (ack.magic != MAGIC || ack.yardGroup != YARD_GROUP) return;
    if (!hubPaired || memcmp(hubMac, src, 6) != 0) {
      memcpy(hubMac, src, 6);
      addPeerIfMissing(hubMac);
      hubPaired = true;
      saveHubMac();
      Serial.printf("[PAIRED] hub %02X:%02X:%02X:%02X:%02X:%02X\n",
                    hubMac[0], hubMac[1], hubMac[2], hubMac[3], hubMac[4], hubMac[5]);
    }
    return;
  }
  if (!hubPaired || memcmp(hubMac, src, 6) != 0) return;
  if (type == TYPE_COMMAND) {
    handleCommand(data, len);
  } else if (type == TYPE_MESH_BEACON) {
    startMeshRound(data, len, rssi);
  } else if (type == TYPE_MESH_PROBE && meshActive) {
    MeshProbe probe;
    if (len < (int)sizeof(probe)) return;
    memcpy(&probe, data, sizeof(probe));
    if (probe.magic == MAGIC && probe.round == meshRound) {
      recordPeer(probe.nodeId, rssi);
    }
  }
}

// ---------------------------------------------------------------------------
// Sensing
// ---------------------------------------------------------------------------

float calculateIsothermWb(float tempC, float rhPct) {
  float aw = constrain(rhPct / 100.0f, 0.05f, 0.98f);
  float tempK = tempC + 273.15f;
  float denominator = ISO_A * (tempK + ISO_B);
  float mDb = powf(-logf(1.0f - aw) / denominator, 1.0f / ISO_C);
  if (!isfinite(mDb) || mDb <= 0.0f) return 0.0f;
  return (mDb / (100.0f + mDb)) * 100.0f;
}

void readPads(float *fusedWb, float *wettestWb, uint8_t *mask) {
  const uint8_t pins[4] = {PAD_PIN_1, PAD_PIN_2, PAD_PIN_3, PAD_PIN_4};
  uint8_t active = 0;
  float sum = 0.0f;
  float wettest = 0.0f;
  for (uint8_t i = 0; i < 4; i++) {
    int raw = touchRead(pins[i]);
    float norm = (float)(PAD_AIR_RAW - raw) / (float)(PAD_AIR_RAW - PAD_WET_RAW);
    norm = constrain(norm, 0.0f, 1.0f);
    if (norm < PAD_AIR_GAP) continue;
    float padWb = norm * 25.0f;
    sum += padWb;
    wettest = max(wettest, padWb);
    active |= (uint8_t)(1u << i);
  }
  *mask = active;
  *wettestWb = wettest;
  *fusedWb = active == 0 ? 0.0f : sum / (float)__builtin_popcount(active);
}

uint8_t riskFor(float basisWb, float tempC) {
  if (basisWb > CRITICAL_WB) return 2;
  if (basisWb > RISK_WB && tempC > RISK_TEMP_C) return 1;
  return 0;
}

// ---------------------------------------------------------------------------
// Loop
// ---------------------------------------------------------------------------

void sendHello() {
  HelloFrame hello = {};
  hello.magic = MAGIC;
  hello.type = TYPE_HELLO;
  hello.version = FIRMWARE_VERSION;
  memcpy(hello.nodeId, nodeId, sizeof(hello.nodeId));
  hello.yardGroup = YARD_GROUP;
  esp_now_send(broadcastMac, (uint8_t *)&hello, sizeof(hello));
}

void setup() {
  Serial.begin(115200);
  pinMode(FIND_ME_LED, OUTPUT);
  digitalWrite(FIND_ME_LED, LOW);

  buildNodeId();
  prefs.begin("safeheap", true);
  sequence = prefs.getUChar("seq", 0);
  if (prefs.getBytesLength("hub_mac") == 6) {
    prefs.getBytes("hub_mac", hubMac, 6);
    hubPaired = true;
  }
  prefs.end();

  Wire.begin(21, 22);
  if (!sht4.begin(&Wire)) {
    Serial.println("[ERROR] SHT4x not found on SDA=21 SCL=22");
  } else {
    sht4.setPrecision(SHT4X_HIGH_PRECISION);
    sht4.setHeater(SHT4X_NO_HEATER);
  }

  WiFi.mode(WIFI_STA);
  WiFi.disconnect();
  esp_wifi_set_channel(1, WIFI_SECOND_CHAN_NONE);
  if (esp_now_init() != ESP_OK) {
    Serial.println("[ERROR] ESP-NOW init failed; rebooting");
    ESP.restart();
  }
  esp_now_register_send_cb(onSent);
  esp_now_register_recv_cb(onDataRecv);
  addPeerIfMissing(broadcastMac);
  if (hubPaired) addPeerIfMissing(hubMac);

  Serial.printf("[OK] %s online, %s\n", nodeId, hubPaired ? "hub restored" : "looking for hub");
  sendHello();
  delay(300);
}

void loop() {
  if (!hubPaired) {
    sendHello();
  }

  sensors_event_t humidityEvent;
  sensors_event_t tempEvent;
  float tempC = NAN;
  float rhPct = NAN;
  if (sht4.getEvent(&humidityEvent, &tempEvent)) {
    tempC = tempEvent.temperature;
    rhPct = humidityEvent.relative_humidity;
  }

  float airWb = isfinite(tempC) && isfinite(rhPct) ? calculateIsothermWb(tempC, rhPct) : 0.0f;
  float padWb = 0.0f;
  float wettestWb = 0.0f;
  uint8_t padMask = 0;
  readPads(&padWb, &wettestWb, &padMask);
  float fusedWb = padMask == 0 ? airWb : 0.65f * airWb + 0.35f * padWb;
  float basisWb = padMask == 0 ? airWb : max(fusedWb, wettestWb);
  uint8_t risk = riskFor(basisWb, isfinite(tempC) ? tempC : 0.0f);

  SphereFrame frame = {};
  frame.version = FIRMWARE_VERSION;
  memcpy(frame.nodeId, nodeId, sizeof(frame.nodeId));
  frame.seq = sequence++;
  frame.tempCenti = isfinite(tempC) ? (int16_t)lroundf(tempC * 100.0f) : 0;
  frame.rhPermille = isfinite(rhPct) ? (uint16_t)lroundf(constrain(rhPct, 0.0f, 100.0f) * 10.0f) : 0;
  frame.moistureCenti = (uint16_t)lroundf(constrain(fusedWb, 0.0f, 100.0f) * 100.0f);
  frame.padMask = padMask;
  frame.risk = risk;
  frame.flags = findMeUntil ? 1 : 0;

  esp_now_send(hubPaired ? hubMac : broadcastMac, (uint8_t *)&frame, sizeof(frame));
  // Preserve the sequence across a reset, but do not wear the NVS flash by
  // writing every ten seconds.
  if ((sequence & 0x1F) == 0) saveHubMac();

  Serial.printf("{\"node_id\":\"%s\",\"seq\":%u,\"temp_c\":%.1f,\"rh_pct\":%.1f,"
                "\"moisture_wb\":%.1f,\"active_pads\":%u,\"risk_level\":\"%s\"}\n",
                nodeId, frame.seq, tempC, rhPct, fusedWb,
                (unsigned)__builtin_popcount(padMask),
                risk == 2 ? "CRITICAL" : risk == 1 ? "RISK" : "NORMAL");

  // A scheduled mesh round: broadcast our probe once our slot arrives, then
  // report every neighbour we heard back to the pinned hub.
  if (meshActive && (int32_t)(millis() - meshProbeAt) >= 0 && meshProbeAt != 0) {
    MeshProbe probe = {};
    probe.magic = MAGIC;
    probe.type = TYPE_MESH_PROBE;
    probe.version = FIRMWARE_VERSION;
    memcpy(probe.nodeId, nodeId, sizeof(probe.nodeId));
    probe.round = meshRound;
    esp_now_send(broadcastMac, (uint8_t *)&probe, sizeof(probe));
    meshProbeAt = 0;
  }
  if (meshActive && meshReportAt != 0 && (int32_t)(millis() - meshReportAt) >= 0) {
    uint8_t buffer[sizeof(MeshReportHeader) + sizeof(MeshReportEntry) * 6] = {};
    MeshReportHeader header = {};
    header.magic = MAGIC;
    header.type = TYPE_MESH_REPORT;
    memcpy(header.nodeId, nodeId, sizeof(header.nodeId));
    header.round = meshRound;
    header.count = meshPeerCount;
    memcpy(buffer, &header, sizeof(header));
    if (meshPeerCount > 0) {
      memcpy(buffer + sizeof(header), meshPeers, sizeof(MeshReportEntry) * meshPeerCount);
    }
    esp_now_send(hubPaired ? hubMac : broadcastMac, buffer,
                 sizeof(header) + sizeof(MeshReportEntry) * meshPeerCount);
    // The hub also needs the hub->sphere RSSI; it measures that itself.
    (void)meshHubRssi;
    meshActive = false;
    meshReportAt = 0;
    meshPeerCount = 0;
  }

  if (findMeUntil && (int32_t)(millis() - findMeOffAt) >= 0) {
    digitalWrite(FIND_ME_LED, LOW);
    findMeUntil = 0;
  }

#if DEMO_MODE
  delay(SAMPLE_INTERVAL_MS);
#else
  esp_sleep_enable_timer_wakeup(DEEP_SLEEP_SECONDS * 1000000ULL);
  esp_deep_sleep_start();
#endif
}

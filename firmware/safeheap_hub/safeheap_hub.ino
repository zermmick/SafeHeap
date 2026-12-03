/*
 * SafeHeap totem hub firmware — ESP32-WROOM-32 + microSD.
 *
 * The hub is the only always-on radio. It:
 *   - learns every sphere's MAC from its HELLO and answers with an ACK,
 *   - prints one flat JSON line per telemetry frame for the USB bridge,
 *   - logs every frame to microSD as the black box,
 *   - runs anchor-free neighbour rounds and prints one `neighbors` line,
 *   - accepts PING / STOP_PING / totem commands from the Serial Monitor.
 *
 * It deliberately does NOT join Wi-Fi. The bridge on the laptop forwards the
 * serial lines to the API, so the radio stays on ESP-NOW channel 1 and never
 * time-shares with venue Wi-Fi.
 *
 * Libraries: built into the ESP32 Arduino core (3.x): ESP-NOW, WiFi, SPI, SD.
 * Wiring: microSD VCC=3V3, GND=GND, SCK=18, MISO=19, MOSI=23, CS=4.
 *
 * The 24-byte frame layout must stay in sync with safeheap_sphere.ino.
 */

#include <Arduino.h>
#include <WiFi.h>
#include <esp_now.h>
#include <esp_wifi.h>
#include <SPI.h>
#include <SD.h>

#define FIRMWARE_VERSION 1
#define YARD_GROUP 0x53484F50UL  // must match the sphere
#define MAX_PEERS 32
#define MAX_MESH_REPORTS 16
#define MAX_REPORT_PEERS 6
#define SD_CS_PIN 4
#define MESH_SLOT_COUNT 8
#define MESH_SLOT_MS 60
#define MESH_COLLECT_MS (MESH_SLOT_COUNT * MESH_SLOT_MS + 1200UL)
#define HUB_JSON_MAX_MS 10UL * 60UL * 1000UL

struct __attribute__((packed)) SphereFrame {
  uint8_t version;
  char nodeId[8];
  uint8_t seq;
  int16_t tempCenti;
  uint16_t rhPermille;
  uint16_t moistureCenti;
  uint8_t padMask;
  uint8_t risk;
  uint8_t flags;
  uint8_t reserved[5];
};
static_assert(sizeof(SphereFrame) == 24, "the locked ESP-NOW frame is 24 bytes");

struct __attribute__((packed)) HelloFrame {
  uint32_t magic;
  uint8_t type;
  uint8_t version;
  char nodeId[8];
  uint32_t yardGroup;
};

struct __attribute__((packed)) AckFrame {
  uint32_t magic;
  uint8_t type;
  uint8_t version;
  uint32_t yardGroup;
};

struct __attribute__((packed)) CommandFrame {
  uint32_t magic;
  uint8_t type;
  uint8_t version;
  uint8_t command;
  uint8_t value;
  char target[8];
};

struct __attribute__((packed)) MeshBeacon {
  uint32_t magic;
  uint8_t type;
  uint8_t version;
  uint16_t round;
  uint16_t slotCount;
  uint16_t slotMs;
};

struct __attribute__((packed)) MeshProbe {
  uint32_t magic;
  uint8_t type;
  uint8_t version;
  char nodeId[8];
  uint16_t round;
};

struct __attribute__((packed)) MeshReportHeader {
  uint32_t magic;
  uint8_t type;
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

const uint32_t MAGIC = 0x53484550UL;
const uint8_t TYPE_HELLO = 1;
const uint8_t TYPE_ACK = 2;
const uint8_t TYPE_COMMAND = 3;
const uint8_t TYPE_MESH_BEACON = 4;
const uint8_t TYPE_MESH_PROBE = 5;
const uint8_t TYPE_MESH_REPORT = 6;

struct Peer {
  uint8_t mac[6];
  char id[8];
  int8_t rssi;
  uint32_t lastMs;
};

Peer peers[MAX_PEERS];
size_t peerCount = 0;
uint8_t broadcastMac[6] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};
char hubId[8] = "HUB-0000";
bool sdReady = false;

bool meshActive = false;
uint16_t meshRound = 1;
uint32_t meshEndsAt = 0;
uint8_t meshReportCount = 0;
MeshReportHeader meshReports[MAX_MESH_REPORTS];
MeshReportEntry meshEntries[MAX_MESH_REPORTS][MAX_REPORT_PEERS];

char commandLine[32];
size_t commandLength = 0;

void buildHubId() {
  uint64_t chip = ESP.getEfuseMac();
  snprintf(hubId, sizeof(hubId), "HUB-%04X", (uint16_t)(chip >> 32));
}

void copyId(char *destination, size_t size, const char *source) {
  strncpy(destination, source, size);
  destination[size - 1] = '\0';
}

const char *riskName(uint8_t risk) {
  if (risk == 2) return "CRITICAL";
  if (risk == 1) return "RISK";
  return "NORMAL";
}

void addPeer(const uint8_t *mac) {
  if (esp_now_is_peer_exist(mac)) return;
  esp_now_peer_info_t peer = {};
  memcpy(peer.peer_addr, mac, 6);
  peer.channel = 1;
  peer.encrypt = false;
  esp_now_add_peer(&peer);
}

Peer *findPeerByMac(const uint8_t *mac) {
  for (size_t i = 0; i < peerCount; i++) {
    if (memcmp(peers[i].mac, mac, 6) == 0) return &peers[i];
  }
  return nullptr;
}

Peer *findPeerById(const char *id) {
  for (size_t i = 0; i < peerCount; i++) {
    if (strncmp(peers[i].id, id, sizeof(peers[i].id)) == 0) return &peers[i];
  }
  return nullptr;
}

Peer *upsertPeer(const uint8_t *mac, const char *id, int8_t rssi) {
  Peer *peer = findPeerByMac(mac);
  if (!peer) {
    if (peerCount >= MAX_PEERS) return nullptr;
    peer = &peers[peerCount++];
    memcpy(peer->mac, mac, 6);
    copyId(peer->id, sizeof(peer->id), id);
    addPeer(mac);
    Serial.printf("[NEW] %s %02X:%02X:%02X:%02X:%02X:%02X\n",
                  peer->id, mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
  } else if (id[0] != '\0') {
    copyId(peer->id, sizeof(peer->id), id);
  }
  peer->rssi = rssi;
  peer->lastMs = millis();
  return peer;
}

void sendAck(const uint8_t *mac) {
  AckFrame ack = {};
  ack.magic = MAGIC;
  ack.type = TYPE_ACK;
  ack.version = FIRMWARE_VERSION;
  ack.yardGroup = YARD_GROUP;
  esp_now_send(mac, (uint8_t *)&ack, sizeof(ack));
}

void sendCommandTo(Peer *peer, uint8_t command, uint8_t value) {
  if (!peer) return;
  CommandFrame frame = {};
  frame.magic = MAGIC;
  frame.type = TYPE_COMMAND;
  frame.version = FIRMWARE_VERSION;
  frame.command = command;
  frame.value = value;
  copyId(frame.target, sizeof(frame.target), peer->id);
  esp_now_send(peer->mac, (uint8_t *)&frame, sizeof(frame));
}

void sendCommandToAll(uint8_t command, uint8_t value) {
  for (size_t i = 0; i < peerCount; i++) sendCommandTo(&peers[i], command, value);
}

void logFrame(const SphereFrame &frame, int8_t rssi) {
  if (!sdReady) return;
  File file = SD.open("/safeheap_log.csv", FILE_APPEND);
  if (!file) return;
  file.printf("%lu,%s,%u,%.2f,%.1f,%.2f,%u,%s,%d\n",
              (unsigned long)millis(), frame.nodeId, frame.seq,
              frame.tempCenti / 100.0f, frame.rhPermille / 10.0f,
              frame.moistureCenti / 100.0f, __builtin_popcount(frame.padMask),
              riskName(frame.risk), rssi);
  file.close();
}

void printTelemetry(const SphereFrame &frame, int8_t rssi) {
  // Exactly the flat JSON the USB bridge forwards to /api/heap/telemetry.
  Serial.printf(
      "{\"node_id\":\"%s\",\"seq\":%u,\"temp_c\":%.2f,\"rh_pct\":%.1f,"
      "\"moisture_wb\":%.2f,\"rssi_drop_db\":0.0,\"hub_rssi\":%d,"
      "\"active_pads\":%u,\"risk_level\":\"%s\"}\n",
      frame.nodeId, frame.seq, frame.tempCenti / 100.0f,
      frame.rhPermille / 10.0f, frame.moistureCenti / 100.0f, rssi,
      __builtin_popcount(frame.padMask), riskName(frame.risk));
}

void startMeshRound() {
  if (meshActive) return;
  meshActive = true;
  meshRound++;
  meshReportCount = 0;
  MeshBeacon beacon = {};
  beacon.magic = MAGIC;
  beacon.type = TYPE_MESH_BEACON;
  beacon.version = FIRMWARE_VERSION;
  beacon.round = meshRound;
  beacon.slotCount = MESH_SLOT_COUNT;
  beacon.slotMs = MESH_SLOT_MS;
  esp_now_send(broadcastMac, (uint8_t *)&beacon, sizeof(beacon));
  meshEndsAt = millis() + MESH_COLLECT_MS;
  Serial.printf("[MESH] round %u starts; collecting for %u ms\n",
                meshRound, (unsigned)MESH_COLLECT_MS);
}

void finishMeshRound() {
  if (!meshActive) return;
  meshActive = false;
  Serial.printf(
      "{\"hub_id\":\"%s\",\"round\":%u,\"neighbors\":[",
      hubId, meshRound);
  bool first = true;
  // Peer reports: who each sphere heard during the round.
  for (uint8_t report = 0; report < meshReportCount; report++) {
    if (!first) Serial.print(',');
    first = false;
    Serial.printf("{\"node_id\":\"%s\",\"neighbors\":[",
                  meshReports[report].nodeId);
    for (uint8_t entry = 0; entry < meshReports[report].count; entry++) {
      if (entry) Serial.print(',');
      Serial.printf("{\"label\":\"%s\",\"rssi\":%d}",
                    meshEntries[report][entry].label,
                    meshEntries[report][entry].rssi);
    }
    Serial.print("]}");
  }
  // The hub's own link to each live sphere pins the graph at the origin.
  unsigned long now = millis();
  for (size_t i = 0; i < peerCount; i++) {
    if (now - peers[i].lastMs > HUB_JSON_MAX_MS) continue;
    if (!first) Serial.print(',');
    first = false;
    Serial.printf("{\"a\":\"%s\",\"b\":\"%s\",\"rssi\":%d}",
                  peers[i].id, hubId, peers[i].rssi);
  }
  Serial.println("]}");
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

  if (type == TYPE_HELLO) {
    if (len < (int)sizeof(HelloFrame)) return;
    HelloFrame hello;
    memcpy(&hello, data, sizeof(hello));
    if (hello.magic != MAGIC || hello.yardGroup != YARD_GROUP) return;
    upsertPeer(src, hello.nodeId, rssi);
    sendAck(src);
    return;
  }

  if (type == TYPE_MESH_REPORT) {
    if (!meshActive) return;
    if (len < (int)sizeof(MeshReportHeader)) return;
    MeshReportHeader header;
    memcpy(&header, data, sizeof(header));
    if (header.magic != MAGIC || header.round != meshRound) return;
    upsertPeer(src, header.nodeId, rssi);
    if (meshReportCount >= MAX_MESH_REPORTS) return;
    uint8_t count = min(header.count, (uint8_t)MAX_REPORT_PEERS);
    size_t needed = sizeof(header) + sizeof(MeshReportEntry) * count;
    if ((size_t)len < needed) return;
    meshReports[meshReportCount] = header;
    meshReports[meshReportCount].count = count;
    if (count) {
      memcpy(meshEntries[meshReportCount], data + sizeof(header),
             sizeof(MeshReportEntry) * count);
    }
    meshReportCount++;
    return;
  }

  if (len == (int)sizeof(SphereFrame) && data[0] == FIRMWARE_VERSION) {
    SphereFrame frame;
    memcpy(&frame, data, sizeof(frame));
    frame.nodeId[sizeof(frame.nodeId) - 1] = '\0';
    upsertPeer(src, frame.nodeId, rssi);
    printTelemetry(frame, rssi);
    logFrame(frame, rssi);
    return;
  }

  // A probe from another sphere is only useful to the spheres; ignore it here.
  if (type == TYPE_MESH_PROBE && len >= (int)sizeof(MeshProbe)) {
    MeshProbe probe;
    memcpy(&probe, data, sizeof(probe));
    if (probe.magic == MAGIC) upsertPeer(src, probe.nodeId, rssi);
  }
}

void handleCommandLine(const char *line) {
  if (strncmp(line, "PING:", 5) == 0) {
    Peer *peer = findPeerById(line + 5);
    if (peer) {
      sendCommandTo(peer, 1, 1);
      Serial.printf("[TX] PING:%s\n", peer->id);
    } else {
      Serial.printf("[WARN] no peer %s\n", line + 5);
    }
  } else if (strcmp(line, "STOP_PING") == 0) {
    sendCommandToAll(2, 0);
    Serial.println("[TX] STOP_PING");
  } else if (strcmp(line, "G") == 0) {
    sendCommandToAll(3, 0);
    Serial.println("[TX] TOTEM:GREEN");
  } else if (strcmp(line, "Y") == 0) {
    sendCommandToAll(3, 1);
    Serial.println("[TX] TOTEM:YELLOW");
  } else if (strcmp(line, "R") == 0) {
    sendCommandToAll(3, 2);
    Serial.println("[TX] TOTEM:RED");
  } else if (strcmp(line, "M") == 0 || strcmp(line, "MESH") == 0) {
    startMeshRound();
  } else if (line[0] != '\0') {
    Serial.printf("[WARN] unknown command '%s' (PING:SH-01, STOP_PING, G/Y/R, M)\n", line);
  }
}

void pollSerial() {
  while (Serial.available()) {
    char ch = (char)Serial.read();
    if (ch == '\n' || ch == '\r') {
      commandLine[commandLength] = '\0';
      handleCommandLine(commandLine);
      commandLength = 0;
    } else if (commandLength < sizeof(commandLine) - 1) {
      commandLine[commandLength++] = ch;
    }
  }
}

void setup() {
  Serial.begin(115200);
  buildHubId();

  SPI.begin(18, 19, 23, SD_CS_PIN);
  if (SD.begin(SD_CS_PIN)) {
    sdReady = true;
    File file = SD.open("/safeheap_log.csv", FILE_APPEND);
    if (file) {
      file.println("millis,node_id,seq,temp_c,rh_pct,moisture_wb,active_pads,risk_level,hub_rssi");
      file.close();
    }
    Serial.println("[OK] microSD mounted");
  } else {
    Serial.println("[WARN] microSD init failed; serial-only logging");
  }

  WiFi.mode(WIFI_STA);
  WiFi.disconnect();
  esp_wifi_set_channel(1, WIFI_SECOND_CHAN_NONE);
  if (esp_now_init() != ESP_OK) {
    Serial.println("[ERROR] ESP-NOW init failed; rebooting");
    ESP.restart();
  }
  esp_now_register_recv_cb(onDataRecv);
  addPeer(broadcastMac);
  Serial.printf("[OK] %s online; waiting for spheres\n", hubId);
}

void loop() {
  pollSerial();
  if (meshActive && (int32_t)(millis() - meshEndsAt) >= 0) {
    finishMeshRound();
  }
}

# Ball firmware — real sensor to the website

This is the smallest honest version of Way B: **each ball is its own sender**.
An ESP32 with an SHT30 or DHT22 connects to Wi-Fi and posts one reading every
5 seconds to the SafeHeap API. No separate hub box is needed for the demo.

```
SHT30 or DHT22 → ESP32 → your Wi-Fi → SafeHeap API → website
```

It sends **temperature and relative humidity only**. It sends no moisture value
and `riskLevel: "UNKNOWN"`, because these sensors do not measure copra moisture.
The site will show the ball as heard and “waiting for moisture values”. That is
correct, not a bug. Moisture needs the copper pads plus calibration.

## What you need

- 1 ESP32 development board per ball (classic ESP32 or ESP32-C3 both work).
- Ball A: SHT30 module (I2C). Ball B: DHT22 module (one data pin).
- 4 jumper wires per ball, a USB cable, and a 2.4 GHz Wi-Fi network.
- Arduino IDE on the laptop.

## 1. Wire it

**SHT30 (I2C)**

| SHT30 | ESP32 |
|---|---|
| VIN | 3V3 |
| GND | GND |
| SDA | GPIO21 (ESP32-C3: GPIO8) |
| SCL | GPIO22 (ESP32-C3: GPIO9) |

**DHT22**

| DHT22 | ESP32 |
|---|---|
| VCC | 3V3 |
| GND | GND |
| DATA | GPIO4 |

Most DHT22 modules include the 10 kΩ pull-up. A bare sensor needs one between
DATA and 3V3.

## 2. Install the Arduino pieces

1. Arduino IDE → **Boards Manager** → install **esp32** by Espressif.
2. **Library Manager** → install:
   - **ArduinoJson** (version 7.x)
   - **Adafruit SHT31** (works with SHT30; accept its dependencies)
   - **DHT sensor library** by Adafruit **and** **Adafruit Unified Sensor**
3. Open `safeheap_ball/safeheap_ball.ino`.
4. Copy `config.example.h` to `config.h` in the same folder.

## 3. Fill in `config.h`

Ball A (SHT30):

```cpp
#define WIFI_SSID "your-wifi"
#define WIFI_PASSWORD "your-password"
#define API_BASE "http://192.168.1.20:8080"   // your laptop's LAN IP
#define BATCH_ID "POLLACHI-2026-11-B04"
#define HUB_ID "BALL-A"
#define NODE_ID "DEV-A1-1"
#define SLOT_ID "A1-1"
#define SENSOR_KIND SENSOR_SHT30
```

Ball B (DHT22): same file on that board, change `HUB_ID` to `BALL-B`,
`NODE_ID` to `DEV-B2-2`, `SLOT_ID` to `B2-2`, and
`SENSOR_KIND` to `SENSOR_DHT22`.

`SLOT_ID` must be one of the demo batch's 27 slot IDs (`A1-1` … `C3-3`). Two
balls must never use the same slot. A slot is a label in the demo layout, not a
surveyed position in the heap.

### Do not use 127.0.0.1

The board is a separate computer. `127.0.0.1` means “this board”, so it can never
reach your laptop. Use the laptop's LAN address, found with `ipconfig` on
Windows or `ifconfig`/`ip addr` on macOS/Linux. The phone/laptop and the ESP32
must be on the same Wi-Fi.

Test before flashing: open `http://<laptop-ip>:8080/api/health` in a phone
browser on the same Wi-Fi. If it does not load, Windows Firewall is blocking
port 8080 — allow it for private networks.

The API already listens on all interfaces by default (`SAFEHEAP_HOST=0.0.0.0`).

## 4. Flash and watch

1. Select the board and port, then Upload.
2. Open **Serial Monitor** at **115200**.
3. You should see the IP, then every 5 seconds:
   `[http] /api/ingest -> 202 {"accepted":1,...}`

Common failures:

| Serial says | Meaning |
|---|---|
| `SHT30 not found` | wrong pins, loose wire, or address 0x45 instead of 0x44 |
| `read failed` | DHT22 wiring or missing pull-up; DHT reads at most every 2 s |
| `401` | wrong `API_TOKEN` (hosted demo or customer batch) |
| `403` | customer batch: the `NODE_ID` is not registered, or the hub credential belongs to another tenant |
| `400` | a field broke the contract; the ball drops that reading and logs it |

## 5. What you should see on the site

Within about 4 seconds the yard shows the ball as reported, with its temperature
and humidity in the sphere detail. The banner says it is waiting for moisture,
which is the truth for these sensors. The sparkline and CSV need moisture data
and will stay empty until you add pads or a calibrated model.

## 6. Hosted instead of laptop

- `API_BASE` → `https://<your-host>`
- `API_TOKEN` → the server's `SAFEHEAP_INGEST_TOKEN` for the demo batch.
- The sketch uses `setInsecure()` for HTTPS so the demo is easy to start. For
  anything beyond a demo, pin the server's CA certificate.

## 7. Two balls, one laptop

Both post to the same batch. The API keeps **200 reports per ball**; at 5 s that
is about 16 minutes of trend, and the site requests all 200. If you need a
longer record, raise `UPLOAD_INTERVAL_MS` (900000 = 15 minutes, the product
cadence) or increase the caps in `server/src/heap.rs`.

## Limits

- No moisture, no risk colour: SHT30/DHT22 measure air, not copra.
- Readings are buffered for 12 samples (~1 minute) while offline; there is no
  microSD queue in this sketch.
- Time comes from NTP. Until it syncs, readings are sent with
  `timestampQuality: "UNSYNCED"` and cannot be placed correctly in history.
- This sketch has not been compiled or flashed in this repository’s test run;
  the payload it sends is verified against the API, but wiring and libraries
  are checked on your desk.

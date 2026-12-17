/*
 * แตงกวารู้ท่า : เฟิร์มแวร์สำหรับบอร์ด Cucumber RS (ESP32-S2 + MPU-6050)
 *
 * หน้าที่ของบอร์ดมีแค่ 2 อย่าง (ส่วน AI อยู่ในเบราว์เซอร์)
 *   1) อ่านการเคลื่อนไหว 50 ครั้ง/วินาที แล้วส่งให้หน้าเว็บ ทั้งทาง USB และ Wi-Fi (MQTT)
 *   2) รับคำสั่งจากหน้าเว็บ แล้วเปลี่ยนสีไฟ RGB บนบอร์ด
 *
 * ไม่มีรหัส Wi-Fi อยู่ในโค้ดนี้ หน้าเว็บส่งให้ทางสาย USB แล้วบอร์ดเก็บไว้ในหน่วยความจำของตัวเอง
 *
 * Arduino IDE : Board = ESP32S2 Dev Module, Tools > USB CDC On Boot = Enabled
 * Library     : PubSubClient (Nick O'Leary), ArduinoJson 7 (Benoit Blanchon)
 */
#include <Wire.h>
#include <WiFi.h>
#include <Preferences.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>

// ---------- ค่าที่ปรับได้ ----------
const char*    MQTT_HOST  = "broker.emqx.io";   // ต้องเป็นที่เดียวกับ docs/js/config.js
const uint16_t MQTT_PORT  = 1883;
const char*    TOPIC_BASE = "aiot-cucumber";
const uint32_t SAMPLE_MS  = 20;                 // 20 ms = 50 Hz
const int      PER_PACKET = 10;                 // 10 ตัวอย่าง = ส่ง 5 ข้อความ/วินาที
const uint32_t STREAM_TIMEOUT_MS = 30000;       // ไม่มีหน้าเว็บดูอยู่เกิน 30 วินาที ให้หยุดส่ง

// ---------- ขาของบอร์ด Cucumber RS ----------
const int     PIN_SDA = 41, PIN_SCL = 40;       // บัส I2C ของเซ็นเซอร์บนบอร์ด
const int     PIN_RGB = 18, PIN_LED = 2;
const uint8_t MPU_ADDR = 0x68;

// บอร์ดมี USB 2 ช่อง จึงคุยได้ทั้งสองช่อง เสียบช่องไหนก็ได้
#if ARDUINO_USB_CDC_ON_BOOT
  #define UART_PORT Serial0                     // ช่อง DEBUG
  #define HAS_USB_PORT 1                        // ช่อง OTG = Serial
#else
  #define UART_PORT Serial
  #define HAS_USB_PORT 0
#endif

struct Packet { int16_t v[PER_PACKET * 6]; };   // ax ay az (mg)  gx gy gz (องศา/วินาที)

WiFiClient    net;
PubSubClient  mqtt(net);
Preferences   store;
QueueHandle_t packets;
String        wifiSsid, wifiPass, room;
volatile bool mpuOk = false;
uint32_t      usbWatchUntil = 0, mqttWatchUntil = 0;   // ส่งข้อมูลถึงเวลานี้

// ==================== 1) ไฟ ====================
void setLed(uint8_t r, uint8_t g, uint8_t b) {
  rgbLedWrite(PIN_RGB, r, g, b);
  digitalWrite(PIN_LED, (r || g || b) ? HIGH : LOW);   // LED ธรรมดา ติดเมื่อ RGB ติด
}

// ==================== 2) เซ็นเซอร์ MPU-6050 ====================
bool mpuWrite(uint8_t reg, uint8_t value) {
  Wire.beginTransmission(MPU_ADDR);
  Wire.write(reg);
  Wire.write(value);
  return Wire.endTransmission() == 0;
}

bool mpuBegin(int sda, int scl) {
  Wire.end();
  Wire.begin(sda, scl, 400000);
  if (!mpuWrite(0x6B, 0)) return false;         // ปลุกเซ็นเซอร์
  mpuWrite(0x1A, 4);                            // กรองสัญญาณรบกวน ~20 Hz (พอดีกับ 50 Hz)
  mpuWrite(0x1B, 1 << 3);                       // gyro  +/-500 องศา/วินาที
  mpuWrite(0x1C, 1 << 3);                       // accel +/-4 g
  return true;
}

bool mpuRead(int16_t out[6]) {
  Wire.beginTransmission(MPU_ADDR);
  Wire.write(0x3B);
  if (Wire.endTransmission(false) != 0) return false;
  if (Wire.requestFrom(MPU_ADDR, (uint8_t)14) != 14) return false;
  int16_t raw[7];                               // ax ay az อุณหภูมิ gx gy gz
  for (int i = 0; i < 7; i++) {
    uint8_t high = Wire.read();
    uint8_t low  = Wire.read();
    raw[i] = (int16_t)((high << 8) | low);
  }
  for (int i = 0; i < 3; i++) {
    out[i]     = (int32_t)raw[i] * 1000 / 8192; // 8192 = 1 g  ->  หน่วย mg
    out[i + 3] = raw[i + 4] / 65.5f;            // 65.5 = 1 องศา/วินาที
  }
  return true;
}

// งานแยก: อ่านเซ็นเซอร์ตรงเวลา แม้ตอนที่ loop() กำลังรอ Wi-Fi
void sensorTask(void*) {
  Packet p;
  int n = 0;
  TickType_t wake = xTaskGetTickCount();
  for (;;) {
    vTaskDelayUntil(&wake, pdMS_TO_TICKS(SAMPLE_MS));
    if (!mpuOk) {                               // หาไม่เจอ ลองใหม่ทุก 1 วินาที
      // เอกสารบอร์ดบางฉบับเขียน SDA/SCL สลับกัน จึงลองทั้งสองแบบ
      mpuOk = mpuBegin(PIN_SDA, PIN_SCL) || mpuBegin(PIN_SCL, PIN_SDA);
      if (!mpuOk) { vTaskDelay(pdMS_TO_TICKS(1000)); wake = xTaskGetTickCount(); }
      continue;
    }
    if (!mpuRead(&p.v[n * 6])) { mpuOk = false; n = 0; continue; }
    if (++n == PER_PACKET) {
      n = 0;
      if (xQueueSend(packets, &p, 0) != pdTRUE) {   // คิวเต็ม: ทิ้งชุดเก่าสุด
        Packet old;
        xQueueReceive(packets, &old, 0);
        xQueueSend(packets, &p, 0);
      }
    }
  }
}

// ==================== 3) ส่งข้อความออก ====================
String topic(const char* kind) { return String(TOPIC_BASE) + "/" + room + "/" + kind; }

void usbPrintln(const char* line) {
  UART_PORT.println(line);
#if HAS_USB_PORT
  if (Serial) Serial.println(line);
#endif
}

void sendStatus() {
  JsonDocument doc;
  doc["t"]    = "status";
  doc["room"] = room;
  doc["mpu"]  = (bool)mpuOk;
  doc["wifi"] = WiFi.status() == WL_CONNECTED;
  doc["rssi"] = WiFi.status() == WL_CONNECTED ? (int)WiFi.RSSI() : 0;
  doc["mqtt"] = mqtt.connected();
  char line[256];
  serializeJson(doc, line, sizeof(line));
  if (mqtt.connected()) mqtt.publish(topic("status").c_str(), line);
  doc["ssid"] = wifiSsid;                       // ชื่อ Wi-Fi บอกเฉพาะทางสาย USB
  serializeJson(doc, line, sizeof(line));
  usbPrintln(line);
}

void sendPacket(const Packet& p) {
  static uint32_t seq = 0;
  static char line[640];
  int n = snprintf(line, sizeof(line), "{\"t\":\"imu\",\"n\":%lu,\"d\":[", (unsigned long)seq++);
  for (int i = 0; i < PER_PACKET * 6; i++)
    n += snprintf(line + n, sizeof(line) - n, i ? ",%d" : "%d", p.v[i]);
  snprintf(line + n, sizeof(line) - n, "]}");
  uint32_t now = millis();
  if ((int32_t)(usbWatchUntil - now) > 0) usbPrintln(line);
  if ((int32_t)(mqttWatchUntil - now) > 0 && mqtt.connected())
    mqtt.publish(topic("imu").c_str(), line);
}

// ==================== 4) รับคำสั่ง ====================
// รับเฉพาะคำสั่งในรายการนี้ ข้อความอื่นทิ้งหมด
void handleCommand(const char* text, size_t len, bool fromUsb) {
  JsonDocument doc;
  if (deserializeJson(doc, text, len)) return;
  const char* cmd = doc["cmd"] | "";

  if (!strcmp(cmd, "watch")) {                  // หน้าเว็บบอกว่ากำลังดูอยู่
    (fromUsb ? usbWatchUntil : mqttWatchUntil) = millis() + STREAM_TIMEOUT_MS;
    sendStatus();
  } else if (!strcmp(cmd, "led")) {
    setLed(constrain((int)(doc["r"] | 0), 0, 255), constrain((int)(doc["g"] | 0), 0, 255),
           constrain((int)(doc["b"] | 0), 0, 255));
  } else if (!strcmp(cmd, "wifi") && fromUsb) { // ตั้ง Wi-Fi ได้เฉพาะคนที่เสียบสายอยู่
    wifiSsid = doc["ssid"] | "";
    wifiPass = doc["pass"] | "";
    store.putString("ssid", wifiSsid);
    store.putString("pass", wifiPass);
    mqtt.disconnect();
    WiFi.disconnect();
    delay(100);
    if (wifiSsid.length()) WiFi.begin(wifiSsid.c_str(), wifiPass.c_str());
    sendStatus();
  }
}

void readPort(Stream& port, String& buffer) {
  while (port.available()) {
    char c = port.read();
    if (c == '\n') {
      handleCommand(buffer.c_str(), buffer.length(), true);
      buffer = "";
    } else if (buffer.length() < 300) {
      buffer += c;
    }
  }
}

void onMqttMessage(char*, byte* payload, unsigned int len) {
  handleCommand((const char*)payload, len, false);
}

// ==================== 5) ต่อ MQTT ====================
void keepMqtt() {
  static uint32_t lastTry = 0;
  static bool tried = false;
  if (mqtt.connected()) { mqtt.loop(); return; }
  if (WiFi.status() != WL_CONNECTED) return;
  if (tried && millis() - lastTry < 5000) return;
  tried = true;
  String id = "cucumber-" + room + "-" + String((uint32_t)esp_random(), HEX);
  if (mqtt.connect(id.c_str())) mqtt.subscribe(topic("cmd").c_str());
  lastTry = millis();
  sendStatus();
}

// ==================== เริ่มต้น และวนทำงาน ====================
void setup() {
  UART_PORT.setRxBufferSize(1024);
  UART_PORT.begin(115200);
#if HAS_USB_PORT
  Serial.setTxTimeoutMs(50);                    // ไม่มีคนอ่านช่อง USB ก็ไม่ต้องรอนาน
  Serial.begin(115200);
#endif
  pinMode(PIN_LED, OUTPUT);
  setLed(0, 0, 40);                             // น้ำเงิน = กำลังเริ่ม

  store.begin("gesture", false);
  wifiSsid = store.getString("ssid", "");
  wifiPass = store.getString("pass", "");
  room     = store.getString("room", "");
  if (room.isEmpty()) {                         // เปิดครั้งแรก: สุ่มรหัสห้องประจำบอร์ด
    char code[16];
    snprintf(code, sizeof(code), "ck-%08lx", (unsigned long)esp_random());
    room = code;
    store.putString("room", room);
  }

  packets = xQueueCreate(4, sizeof(Packet));
  xTaskCreate(sensorTask, "sensor", 4096, nullptr, 3, nullptr);

  mqtt.setServer(MQTT_HOST, MQTT_PORT);
  mqtt.setBufferSize(1024);
  mqtt.setSocketTimeout(4);
  mqtt.setCallback(onMqttMessage);
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  if (wifiSsid.length()) WiFi.begin(wifiSsid.c_str(), wifiPass.c_str());

  delay(500);
  if (mpuOk) setLed(0, 40, 0);                  // เขียว = พร้อม
  else       setLed(40, 0, 0);                  // แดง = ไม่พบเซ็นเซอร์
  sendStatus();
}

void loop() {
  static String uartLine, usbLine;
  readPort(UART_PORT, uartLine);
#if HAS_USB_PORT
  readPort(Serial, usbLine);
#endif
  keepMqtt();
  Packet p;
  if (xQueueReceive(packets, &p, pdMS_TO_TICKS(10)) == pdTRUE) sendPacket(p);
}

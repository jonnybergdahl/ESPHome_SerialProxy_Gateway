// Serial test device for the gateway: an ordinary ESP32 board with a USB serial
// chip (tested on one with a CP2104). See tools/serial-echo for an ESP32-S3
// with native USB, which can also report the settings the host uses.
//
// - Starts at 115200 8N1 and prints "# serial echo ready, 115200".
// - Every line received (ended by CR, LF or CR+LF) is echoed back, prefixed
//   with the speed: "[115200] hello". Lines are cut at 200 characters.
// - "baud 57600" on its own line changes the speed until the next restart, to
//   test other speeds: the answer comes at the old speed. Set the gateway to
//   the new speed after that. Not every board restarts when the port opens.
//
// Build:
//   arduino-cli compile -b esp32:esp32:esp32 tools/serial-echo-uart
// docs/flashing-esp32.md tells how to flash it through the gateway.

#include <Arduino.h>

static uint32_t baud = 115200;

static void handle(const String &line) {
  if (line.startsWith("baud ")) {
    uint32_t wanted = line.substring(5).toInt();
    if (wanted >= 300 && wanted <= 921600) {
      Serial.printf("# changing to %lu\r\n", (unsigned long)wanted);
      Serial.flush();
      baud = wanted;
      Serial.updateBaudRate(baud);
      return;
    }
  }
  Serial.printf("[%lu] %s\r\n", (unsigned long)baud, line.c_str());
}

void setup() {
  Serial.setRxBufferSize(4096);  // room for many lines sent at once
  Serial.begin(baud);
  Serial.printf("\r\n# serial echo ready, %lu\r\n", (unsigned long)baud);
}

void loop() {
  static String line;
  static bool lastWasCr = false;

  while (Serial.available()) {
    char c = Serial.read();
    // CR, LF and CR+LF all end a line (the LF of a CR+LF is skipped).
    bool skip = (c == '\n' && lastWasCr);
    lastWasCr = (c == '\r');
    if (skip) continue;
    if (c == '\r' || c == '\n') {
      handle(line);
      line = "";
    } else if (line.length() < 200) {
      line += c;
    }
  }
  delay(1);
}

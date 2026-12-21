// Serial test device for the gateway: an ESP32-S3 with native USB (tested on
// a UM TinyS3) that shows up as a USB CDC serial port.
//
// - Every line received (ended by CR, LF or CR+LF) is echoed back, prefixed
//   with the line settings the host has set: "[115200 8N1 dtr=1 rts=0] hello".
//   Lines are cut at 200 characters.
// - When the host changes the baud rate/framing or DTR/RTS, a "#" line reports
//   it. With USB CDC the baud rate is only a setting the host sends, so this
//   shows whether a client's runtime change gets through the gateway.
// - "?" on its own line prints the current settings.
//
// Reboot-to-bootloader on DTR/RTS is turned off so tests can toggle them
// freely. To flash again, hold BOOT while plugging in.
//
// Build (USB-OTG mode is required for the line coding events):
//   arduino-cli compile -b esp32:esp32:um_tinys3:USBMode=default,CDCOnBoot=cdc tools/serial-echo
//   arduino-cli upload -b esp32:esp32:um_tinys3:USBMode=default,CDCOnBoot=cdc -p <port> tools/serial-echo

#include <Arduino.h>
#include <USB.h>

static volatile uint32_t baud = 0;
static volatile uint8_t dataBits = 8, parity = 0, stopBits = 0;
static volatile bool dtr = false, rts = false;
static volatile bool codingChanged = false, stateChanged = false;

static void onUsbEvent(void *, esp_event_base_t, int32_t id, void *eventData) {
  auto *data = static_cast<arduino_usb_cdc_event_data_t *>(eventData);
  if (id == ARDUINO_USB_CDC_LINE_CODING_EVENT) {
    baud = data->line_coding.bit_rate;
    dataBits = data->line_coding.data_bits;
    parity = data->line_coding.parity;
    stopBits = data->line_coding.stop_bits;
    codingChanged = true;
  } else if (id == ARDUINO_USB_CDC_LINE_STATE_EVENT) {
    dtr = data->line_state.dtr;
    rts = data->line_state.rts;
    stateChanged = true;
  }
}

static String settings() {
  static const char parityChars[] = "NOEMS";
  static const char *stopNames[] = {"1", "1.5", "2"};
  char buf[64];
  snprintf(buf, sizeof(buf), "%lu %u%c%s dtr=%d rts=%d", (unsigned long)baud,
           dataBits, parity < 5 ? parityChars[parity] : '?',
           stopBits < 3 ? stopNames[stopBits] : "?", dtr, rts);
  return String(buf);
}

void setup() {
  Serial.enableReboot(false);
  Serial.onEvent(ARDUINO_USB_CDC_LINE_CODING_EVENT, onUsbEvent);
  Serial.onEvent(ARDUINO_USB_CDC_LINE_STATE_EVENT, onUsbEvent);
  Serial.begin();
  USB.productName("Serial Echo");
  USB.begin();
}

void loop() {
  static String line;
  static bool lastWasCr = false;

  if (codingChanged || stateChanged) {
    codingChanged = stateChanged = false;
    Serial.printf("# %s\r\n", settings().c_str());
  }

  while (Serial.available()) {
    char c = Serial.read();
    // CR, LF and CR+LF all end a line (the LF of a CR+LF is skipped).
    bool skip = (c == '\n' && lastWasCr);
    lastWasCr = (c == '\r');
    if (skip) continue;
    if (c == '\r' || c == '\n') {
      if (line == "?") {
        Serial.printf("# %s\r\n", settings().c_str());
      } else {
        Serial.printf("[%s] %s\r\n", settings().c_str(), line.c_str());
      }
      line = "";
    } else if (line.length() < 200) {
      line += c;
    }
  }
  delay(1);
}

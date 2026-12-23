# What does this implement/fix?

On the host platform, a serial proxy client that changes the baud rate, parity, data bits, stop bits or flow control gets `OK` back, but the serial port keeps the settings from the YAML. The host UART only applied its settings once, in `setup()`, and had no `load_settings()` for the serial proxy to call.

- `HostUartComponent` now has `load_settings()`, which applies the current settings to the open port. `setup()` uses the same code.
- RTS/CTS flow control is applied when it is set. Before, the host UART always turned it off.
- Failures to read or apply the port settings are now logged. One visible effect: a port that is not a terminal, such as `/dev/null`, logs an error at startup but still works as before.
- `load_settings()` is optional to override on host, so virtual, mock and external host UARTs still compile unchanged.

If the port refuses the settings, for example because Linux does not have the baud rate, the client now gets `ERROR` and the UART keeps its old settings. The new `settings_applied()`, on host only, tells the serial proxy whether the last `load_settings()` worked. A request for the settings the UART already has is only skipped if they reached the port, so a port that could not be opened answers `ERROR` too.

## Types of changes

- [x] Bugfix (non-breaking change which fixes an issue)
- [ ] New feature (non-breaking change which adds functionality)
- [ ] New developer-facing feature (adds functionality for component developers; no end-user configuration change)
- [ ] Breaking change (fix or feature that would cause existing functionality to not work as expected) — [policy](https://developers.esphome.io/contributing/code/#what-constitutes-a-c-breaking-change)
- [ ] Developer breaking change (an API change that could break external components) — [policy](https://developers.esphome.io/contributing/code/#what-is-considered-public-c-api)
- [ ] Undocumented C++ API change (removal or change of undocumented public methods that lambda users may depend on) — [policy](https://developers.esphome.io/contributing/code/#c-user-expectations)
- [ ] Code quality improvements to existing code or addition of tests
- [ ] Other

**Related issue or feature (if applicable):**

- n/a

**Pull request in [esphome.io](https://github.com/esphome/esphome.io) with documentation (if applicable):**

- n/a

**Pull request in [developers.esphome.io](https://github.com/esphome/developers.esphome.io) with developer documentation (if applicable):**

- n/a

## Test Environment

- [ ] ESP32
- [ ] ESP32 IDF
- [ ] ESP8266
- [ ] RP2040/RP2350
- [ ] BK72xx
- [ ] RTL87xx
- [ ] LN882x
- [ ] nRF52840

Host platform only:

- The new integration test sets the port up on a pty and reconfigures it through the API. It fails on `dev` without this change (the pty stays at 9600) and passes with it. Run on macOS. Its check of an unsupported baud rate only runs on Linux, because macOS accepts any number. A second port that does not exist checks that its YAML settings get `ERROR`.
- The same change on top of 2026.11.0 was tested on a Raspberry Pi Zero W (Raspberry Pi OS trixie, 32-bit) with an ESP32-S3 USB serial device that reports the line settings it gets. The device saw the changes to 9600 and 115200 baud. On macOS it also saw changes to parity, data bits and stop bits.
- On the same Pi, with a pty as the port, a request for 250000 baud now gets `ERROR` both times it is sent, and the port keeps its speed. Before, both got `OK`.

## Example entry for `config.yaml`:

```yaml
host:

api:

uart:
  - id: uart_bus
    port: /dev/ttyUSB0
    baud_rate: 115200

serial_proxy:
  - uart_id: uart_bus
    name: USB serial
    port_type: TTL
```

## Checklist:
  - [x] The code change is tested and works locally.
  - [x] Tests have been added to verify that the new code works (under `tests/` folder).

If user exposed functionality or configuration variables are added/changed:
  - [ ] Documentation added/updated in [esphome.io](https://github.com/esphome/esphome.io).

🤖 Generated with [Claude Code](https://claude.com/claude-code)

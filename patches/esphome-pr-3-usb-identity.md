# What does this implement/fix?

A serial proxy can tell clients which USB device is behind its port, but only for `usb_uart` channels on the ESP32. On the host platform every port reports no identity, so Home Assistant names them all after the "host" board and also lists ports that can't be used.

This fills in the identity for host UARTs:

| Port | Reported |
|---|---|
| On USB (Linux) | Source USB, connected, with the IDs, interface, manufacturer, product and serial number from sysfs |
| Could not be opened, or its device has been removed | Source USB, not connected |
| Open, but not on USB, or on macOS | No identity, as before |

Points to consider:

- For a port that could not be opened, we can't know that it was a USB port. Source USB without the connected flag is the only way the API has to say that nothing is connected, and clients already leave out such ports. The alternative is to report no identity, but then clients offer a port that doesn't work.
- The identity is read when a client subscribes. The host UART doesn't notice devices coming and going, so a client that is already connected isn't told when a device is removed, and a port that was missing at startup still needs a restart.

- The host UART now overrides `UARTComponent::is_connected()`, which always returned true. `zwave_proxy` and `vbus` use it too, so on the host platform they now also see when their port is missing or its device is removed.

No change is needed in the API or in Home Assistant.

## Types of changes

- [ ] Bugfix (non-breaking change which fixes an issue)
- [x] New feature (non-breaking change which adds functionality)
- [ ] New developer-facing feature (adds functionality for component developers; no end-user configuration change)
- [ ] Breaking change (fix or feature that would cause existing functionality to not work as expected) — [policy](https://developers.esphome.io/contributing/code/#what-constitutes-a-c-breaking-change)
- [ ] Developer breaking change (an API change that could break external components) — [policy](https://developers.esphome.io/contributing/code/#what-is-considered-public-c-api)
- [ ] Undocumented C++ API change (removal or change of undocumented public methods that lambda users may depend on) — [policy](https://developers.esphome.io/contributing/code/#c-user-expectations)
- [ ] Code quality improvements to existing code or addition of tests
- [ ] Other

**Related issue or feature (if applicable):**

- n/a

**Pull request in [esphome.io](https://github.com/esphome/esphome.io) with documentation (if applicable):**

- esphome/esphome.io#8542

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

- New unit tests read a made-up sysfs tree: a USB serial port, a CDC ACM port and a port that is not on USB. A new integration test checks a port that is missing, one that is open but not on USB, and, on Linux only, one that goes away while it is open. The integration test fails on `dev` without this change. Both were run on macOS; the Linux-only step ran in CI.
- The same change on top of 2026.11.0 (which has no `interface_description` field yet) was tested on a Raspberry Pi Zero W (Raspberry Pi OS trixie, 32-bit) with a CP2104 adapter, the on-board UART, a missing port and a pty that was closed while open. All were reported as in the table.
- Looking up the adapter by device number was tested on the same Raspberry Pi with the CP2104 under its own name and under another one, as a container can give it.
- An earlier version of this change was tested with Home Assistant 2026.12.3 and an ESP32-S3 with native USB: the port is listed under the device's own name, and ports that could not be opened are left out.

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
  - [x] Documentation added/updated in [esphome.io](https://github.com/esphome/esphome.io).

🤖 Generated with [Claude Code](https://claude.com/claude-code)

# What does this implement/fix?

On the host platform, `uart: port:` only accepted paths with exactly one folder, such as `/dev/ttyUSB0`. Paths like `/dev/serial/by-id/usb-...` and `/dev/pts/0` were refused with "Port must be a valid device path".

The `by-id` paths matter because they stay the same when USB devices are plugged in in another order, while the number in `/dev/ttyUSB0` can change.

Any absolute path with at least one folder is now accepted. Paths that worked before still do. The `uart_tcp` bridge test no longer needs its symlink to get around the limit.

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

Host platform only. The new test checks which paths are accepted and refused. A path with four folders was also used on a Raspberry Pi Zero W, with the same kind of change on top of 2026.11.0.

## Example entry for `config.yaml`:

```yaml
host:

uart:
  - id: uart_bus
    port: /dev/serial/by-id/usb-Silicon_Labs_CP2104_USB_to_UART_Bridge_Controller_01DB0D37-if00-port0
    baud_rate: 115200
```

## Checklist:
  - [x] The code change is tested and works locally.
  - [x] Tests have been added to verify that the new code works (under `tests/` folder).

If user exposed functionality or configuration variables are added/changed:
  - [ ] Documentation added/updated in [esphome.io](https://github.com/esphome/esphome.io).

🤖 Generated with [Claude Code](https://claude.com/claude-code)

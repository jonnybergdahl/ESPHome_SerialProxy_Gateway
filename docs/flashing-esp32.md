# Flashing an ESP32 through the gateway

[Back to the README](../README.md)

An ESP32 board with a USB serial chip and the usual auto-reset circuit can be flashed while it's plugged into the gateway:

1. Put the port in raw TCP mode at 115200 8N1.
2. Connect the GUI's terminal to the port and select **Bootloader**. It should show "waiting for download". Leave the terminal connected, so that the port stays open.
3. Flash with esptool, without its own reset:

   ```sh
   esptool --port socket://usb-gateway.local:3001 --chip esp32 --before no-reset --after no-reset \
     write-flash 0x1000 bootloader.bin 0x8000 partitions.bin 0xe000 boot_app0.bin 0x10000 app.bin
   ```

4. In the terminal, turn **RTS** on and off again to start the new firmware.

esptool's own reset didn't work over RFC 2217 (`Wrong boot mode detected`), so the gateway has to start the bootloader. Raw TCP has a fixed speed, so leave out `--baud`. The files and addresses above are what `arduino-cli compile --output-dir` makes for an ESP32; `boot_app0.bin` comes with the Arduino core.

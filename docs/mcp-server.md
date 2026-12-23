# MCP server

[Back to the README](../README.md)

The web GUI has an MCP server at `http://<host>/mcp`, so AI clients such as Claude Code can use the ports. It is off until you turn it on under **System** > **MCP server**:

| Access | What a client can do |
|---|---|
| Off | Nothing |
| Read-only | See the ports with their devices, settings and clients, the system info and the service logs, and listen to a port for up to 60 seconds |
| Full control | Also send text or bytes, set RTS and DTR, start the bootloader, and change a port's mode, baud rate, format and flow control |

The level applies to all ports, and a change takes effect right away. Turning it on makes a key, and the card shows the command that adds the server to Claude Code:

```sh
claude mcp add --transport http usb-gateway http://usb-gateway.local/mcp --header "Authorization: Bearer <key>"
```

The key is only shown when it is made; the gateway keeps a hash of it. **New key** replaces it. [Removing the account](../README.md#forgot-the-password) also turns the server off and removes the key.

- **Not through MCP:** the account, the key, the access level, detecting ports, and **Reachable from**. A port that is only reachable from the web terminal can't be put in ESPHome or USBTMC mode either, because that would open it to the network. MCP clients can use such a port.
- **Full control and consoles:** a client can type into whatever is logged in on a console. Use **Read-only** on a gateway with consoles, unless you want that.
- **Clients:** a tool call is one more client on the port while it runs. If the port already has four, it refuses rather than disconnect the oldest.
- **Listening:** nothing is recorded, so a client only sees what arrives while it listens. If nobody else is connected, listening opens the serial port, which restarts some boards.
- **ESPHome ports** can be listed and switched to another mode, but not read or written.
- **Encryption:** there is none, so the key can be read on the network, like the GUI's password. Use it only on a network you trust.

It speaks MCP 2026-07-28 and the older versions from 2025-03-26, over Streamable HTTP. Requests from web pages (with an `Origin` header) are refused. Each full control call is written to the GUI's journal, without what was sent: `journalctl -u usb-port-gateway-gui`.

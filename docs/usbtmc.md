# USBTMC instruments

[Back to the README](../README.md)

Many oscilloscopes, multimeters and generators use USBTMC on their USB port instead of a serial port. In USBTMC mode the gateway makes such an instrument look like one with a raw SCPI network port: a client sends commands that end with a newline, and gets the reply to each query.

```python
import pyvisa

scope = pyvisa.ResourceManager("@py").open_resource("TCPIP::usb-gateway.local::3003::SOCKET")
scope.read_termination = scope.write_termination = "\n"
scope.timeout = 12000  # ms, longer than the gateway's own 10 s
print(scope.query("*IDN?"))
```

- **Sharing:** the bridge finishes one command and its reply before the next, and only the client that asked gets the reply.
- **Binary data**, such as screenshots and waveforms, passes intact both ways when it's sent as a block with a length (`#9000036690...`). In PyVISA, read it with `query_binary_values`.
- **No reply:** a query the instrument doesn't answer (such as a misspelled one) holds up its other clients for 10 seconds. The bridge then clears the instrument and checks it with `*IDN?`. The client gets nothing, so give it a longer timeout than that, or it may take a late reply for the answer to its next query.
- **Left out:** the status byte, service requests, triggers and device clear of USBTMC. Raw SCPI has no way to send them.

An instrument with its own network port doesn't need the gateway.

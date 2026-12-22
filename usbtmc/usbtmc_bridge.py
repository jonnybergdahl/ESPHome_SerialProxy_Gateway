#!/usr/bin/env python3
"""Raw SCPI over TCP for USBTMC instruments: socket N on TCP port 300N.

Serves the HAT sockets that are in USBTMC mode, listed in the config file the
web GUI writes:
  {"sockets": {"3": {"max_clients": 4}}}

A client sends SCPI commands that end with a newline, and gets the reply to
each query, like the raw SCPI port of a LAN instrument. In PyVISA:
  TCPIP::<host>::3003::SOCKET, with read_termination = "\\n"

- One command at a time per instrument. A query and its reply are finished
  before the next command, and only the client that asked gets the reply.
- The instrument is only read after a query (a command with a ? in it). Reading
  at other times gives a timeout, and an error on the instrument.
- Replies are read until the instrument's end-of-message flag, so binary data
  passes intact. One read isn't enough: a Rigol MSO1104Z sends even a short
  reply as two messages.
- When a query gets no reply in time, the client gets nothing, and the
  instrument is cleared and checked with *IDN? before the next command.
"""

import argparse
import asyncio
import errno
import fcntl
import json
import os
import signal
import socket
import struct
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

PORT_BASE = 3000
CONFIG_FILE = "/var/lib/serial-gateway/usbtmc.json"
DEV_DIR = "/dev/serial-gateway"
TIMEOUT = 10  # seconds an instrument may take to answer
PROBE_TIMEOUT = 2
READ_SIZE = 65536
MAX_MESSAGE = 16 * 1024 * 1024

# linux/usb/tmc.h
USBTMC_IOCTL_CLEAR = 91 << 8 | 2
USBTMC_IOCTL_SET_TIMEOUT = 1 << 30 | 4 << 16 | 91 << 8 | 10
USBTMC_IOCTL_MSG_IN_ATTR = 2 << 30 | 1 << 16 | 91 << 8 | 24

GONE = {errno.ENODEV, errno.ENOENT, errno.ENXIO, errno.ESHUTDOWN}


def log(text):
    print(text, file=sys.stderr, flush=True)


class Messages:
    """Splits a client's bytes into commands: feed() returns [(command, is_query), ...].

    Commands end with a newline. Newlines and question marks inside a binary
    block (#<digits><length><data>) don't count, nor question marks in quotes.
    """

    def __init__(self):
        self.buf = bytearray()
        self._reset()

    def _reset(self):
        self.pos = 0
        self.block_end = 0
        self.quote = None
        self.query = False

    def feed(self, data):
        buf = self.buf
        buf += data
        out = []
        while self.pos < len(buf):
            c = buf[self.pos]
            if c == 0x0A:
                end = self.pos
                if end > self.block_end and buf[end - 1] == 0x0D:
                    end -= 1
                command = bytes(buf[:end])
                if command.strip():
                    out.append((command, self.query))
                del buf[:self.pos + 1]
                self._reset()
                continue
            if self.quote:
                if c == self.quote:
                    self.quote = None
            elif c in b"\"'":
                self.quote = c
            elif c == ord("?"):
                self.query = True
            elif c == ord("#"):
                skip = self._block()
                if skip is None:
                    break  # the block's header isn't complete yet
                if skip:
                    self.pos += skip  # may be past what has arrived so far
                    self.block_end = self.pos
                    if self.pos > MAX_MESSAGE:
                        raise ValueError("command too long")
                    continue
            self.pos += 1
        if len(buf) > MAX_MESSAGE:
            raise ValueError("command too long")
        return out

    def _block(self):
        """Size of the block at pos with its header, 0 if it isn't one, None if unknown yet."""
        head = self.buf[self.pos + 1:self.pos + 11]
        if not head:
            return None
        count = head[0] - ord("0")
        if not 1 <= count <= 9:
            return 0  # #H1F and such, or #0: a block that ends at the newline
        digits = head[1:1 + count]
        if digits and not digits.isdigit():
            return 0
        if len(digits) < count:
            return None
        return 2 + count + int(digits)


class Instrument:
    """A /dev/usbtmcN device. Every method blocks."""

    def __init__(self, path, timeout=TIMEOUT):
        self.path = path
        self.timeout = timeout
        self.fd = None

    def open(self):
        if self.fd is None:
            self.fd = os.open(self.path, os.O_RDWR | os.O_CLOEXEC)
            self._set_timeout(self.timeout)

    def close(self):
        if self.fd is not None:
            fd, self.fd = self.fd, None
            os.close(fd)

    def _set_timeout(self, seconds):
        fcntl.ioctl(self.fd, USBTMC_IOCTL_SET_TIMEOUT, struct.pack("I", int(seconds * 1000)))

    def _write(self, data):
        if os.write(self.fd, data) != len(data):
            raise OSError(errno.EIO, "command only partly sent")

    def write(self, data):
        was_open = self.fd is not None
        self.open()
        try:
            self._write(data)
        except OSError as e:
            if not (was_open and e.errno in GONE):
                raise
            # Unplugged and back since the last command.
            self.close()
            self.open()
            self._write(data)

    def read(self):
        """Returns (data, True when this was the end of the reply)."""
        data = os.read(self.fd, READ_SIZE)
        attr = bytearray(1)
        fcntl.ioctl(self.fd, USBTMC_IOCTL_MSG_IN_ATTR, attr)
        return data, bool(attr[0] & 1)

    def recover(self):
        """Clear the instrument and check that it answers.

        One clear isn't always enough: on the MSO1104Z the first query after a
        clear can time out, and works after the next clear.
        """
        error = None
        self._set_timeout(PROBE_TIMEOUT)
        for _ in range(3):
            try:
                fcntl.ioctl(self.fd, USBTMC_IOCTL_CLEAR)
                self._write(b"*IDN?\n")
                while not self.read()[1]:
                    pass
                self._set_timeout(self.timeout)
                return
            except OSError as e:
                if e.errno in GONE:
                    raise
                error = e
        raise error


class Socket:
    """One HAT socket: its TCP port, its clients and its instrument."""

    def __init__(self, n, max_clients, instrument):
        self.n = n
        self.max_clients = max_clients
        self.instrument = instrument
        self.clients = []  # oldest first
        self.lock = asyncio.Lock()
        self.executor = ThreadPoolExecutor(max_workers=1)

    async def call(self, func, *args):
        return await asyncio.get_running_loop().run_in_executor(self.executor, func, *args)

    async def serve(self, port):
        waiting = False
        while True:
            try:
                server = await asyncio.start_server(self.client, None, port)
                break
            except OSError as e:
                # ser2net may still have the port for a moment after a mode change.
                if not waiting:
                    log(f"Socket {self.n}: waiting for port {port}: {e}")
                    waiting = True
                await asyncio.sleep(0.5)
        log(f"Socket {self.n}: port {port}")
        async with server:
            await server.serve_forever()

    async def client(self, reader, writer):
        writer.get_extra_info("socket").setsockopt(socket.SOL_SOCKET, socket.SO_KEEPALIVE, 1)
        self.clients.append(writer)
        if len(self.clients) > self.max_clients:
            self.clients.pop(0).close()  # like ser2net's kickolduser
        messages = Messages()
        try:
            async with self.lock:
                await self.call(self.instrument.open)
            while data := await reader.read(65536):
                for command, query in messages.feed(data):
                    if writer.is_closing():
                        return
                    async with self.lock:
                        await self.transact(command, query, writer)
                    await writer.drain()
        except ConnectionError:
            pass
        except (OSError, ValueError) as e:
            log(f"Socket {self.n}: client disconnected: {e}")
        finally:
            if writer in self.clients:
                self.clients.remove(writer)
            writer.close()

    async def transact(self, command, query, writer):
        """Send a command and pass on the reply. Raises OSError when the instrument is gone."""
        try:
            await self.call(self.instrument.write, command + b"\n")
            last = b""
            end = not query
            while not end:
                data, end = await self.call(self.instrument.read)
                last = data[-1:] or last
                writer.write(data)
            if query and last != b"\n":
                writer.write(b"\n")  # clients look for it
        except OSError as e:
            if e.errno in GONE:
                self.drop()
                raise
            log(f"Socket {self.n}: {command[:60]!r}: {e}; clearing the instrument")
            try:
                await self.call(self.instrument.recover)
            except OSError as e2:
                log(f"Socket {self.n}: the instrument doesn't answer: {e2}")
                self.drop()
                raise

    def drop(self):
        """Let go of the device, and of every client, so they notice."""
        self.instrument.close()
        for writer in self.clients:
            writer.close()


async def run(config, dev_dir, timeout):
    sockets = [Socket(int(n), int(s.get("max_clients", 4)), Instrument(f"{dev_dir}/usbtmc{n}", timeout))
               for n, s in config["sockets"].items()]
    stop = asyncio.Event()
    for sig in (signal.SIGTERM, signal.SIGINT):
        asyncio.get_running_loop().add_signal_handler(sig, stop.set)
    tasks = [asyncio.create_task(s.serve(PORT_BASE + s.n)) for s in sockets]
    await stop.wait()
    for t in tasks:
        t.cancel()
    # Finish the commands that are under way: half a reply left in the
    # instrument would come back as the answer to the next query.
    try:
        await asyncio.wait_for(asyncio.gather(*(s.lock.acquire() for s in sockets)), timeout + 5)
    except asyncio.TimeoutError:
        pass
    os._exit(0)


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--config", type=Path, default=Path(CONFIG_FILE))
    ap.add_argument("--dev-dir", default=DEV_DIR)
    ap.add_argument("--timeout", type=float, default=TIMEOUT,
                    help="seconds an instrument may take to answer (default %(default)s)")
    args = ap.parse_args()
    asyncio.run(run(json.loads(args.config.read_text()), args.dev_dir, args.timeout))


if __name__ == "__main__":
    main()

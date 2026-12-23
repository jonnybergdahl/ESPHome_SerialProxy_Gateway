#!/usr/bin/python3 -IS
"""Put a new serial port in raw mode without echo: serial-raw /dev/ttyACM0

Run by 90-usb-port-gateway.rules when a USB serial port appears. A new tty has
echo on, and opening it raises DTR, which makes many devices send a start
message. Until echo is off, that message goes back to the device as input.
stty takes several milliseconds on a Pi Zero to get from the open to the new
settings, long enough for that. So have everything loaded before the open, and
run at real-time priority so nothing gets in between.
The settings stay in place for every later open.
"""
import os
import sys
import termios

path = sys.argv[1]
flags = os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK
tcgetattr, tcsetattr, now = termios.tcgetattr, termios.tcsetattr, termios.TCSANOW
try:
    os.sched_setscheduler(0, os.SCHED_FIFO, os.sched_param(50))
except OSError:
    pass  # Not root: still quick, only less certain

fd = os.open(path, flags)
attrs = tcgetattr(fd)
attrs[0] = attrs[1] = attrs[3] = 0  # iflag, oflag, lflag: no translation, no echo
tcsetattr(fd, now, attrs)
os.close(fd)

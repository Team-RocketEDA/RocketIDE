# SPDX-License-Identifier: MIT
"""Run a command in a pseudo-terminal: stdin and stdout are the terminal, fd 3 takes "cols rows" lines."""

import fcntl
import os
import pty
import select
import signal
import struct
import sys
import termios


def resize(fd: int, cols: int, rows: int) -> None:
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))


def main() -> None:
    cols, rows, command = int(sys.argv[1]), int(sys.argv[2]), sys.argv[3:]
    pid, master = pty.fork()
    if pid == 0:
        os.execvp(command[0], command)

    def stop(*_: object) -> None:
        try:
            os.killpg(pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        sys.exit(0)

    signal.signal(signal.SIGTERM, stop)
    resize(master, cols, rows)
    watched = [0, master, 3]
    while True:
        ready, _, _ = select.select(watched, [], [])
        if master in ready:
            try:
                data = os.read(master, 65536)
            except OSError:
                break
            if not data:
                break
            os.write(1, data)
        if 0 in ready:
            data = os.read(0, 65536)
            if not data:
                break
            os.write(master, data)
        if 3 in ready:
            line = os.read(3, 256).split(b"\n")
            last = [part for part in line if part]
            if not last:
                watched.remove(3)
                continue
            width, height = last[-1].split()
            resize(master, int(width), int(height))
    stop()


if __name__ == "__main__":
    main()

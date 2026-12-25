"""Runs a program in a terminal of its own, as Node cannot make one: pty.py columns rows program [argument...]

What it prints goes to standard output, what is typed comes from standard input, and `columns rows` lines
on descriptor 3 change the size. When standard input closes, the terminal closes too.
"""
import fcntl
import os
import pty
import select
import signal
import struct
import sys
import termios
import time


def resize(fd, columns, rows):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, columns, 0, 0))


def main():
    columns, rows, command = int(sys.argv[1]), int(sys.argv[2]), sys.argv[3:]
    os.set_inheritable(3, False)
    pid, fd = pty.fork()
    if pid == 0:
        resize(0, columns, rows)
        signal.signal(signal.SIGPIPE, signal.SIG_DFL)  # Python ignores it, and that would be passed on
        try:
            os.execvp(command[0], command)
        except OSError as error:
            os.write(2, f"{command[0]}: {error.strerror}\r\n".encode())
            os._exit(127)
    os.set_blocking(fd, False)
    typed = b""
    sizes = b""
    readers = [0, 3, fd]
    while True:
        ready, writable, _ = select.select(readers, [fd] if typed else [], [])
        if fd in ready:
            try:
                data = os.read(fd, 65536)
            except BlockingIOError:
                data = None
            except OSError:  # the last program in it ended
                break
            if data == b"":
                break
            while data:
                data = data[os.write(1, data):]
        if 0 in ready:
            data = os.read(0, 65536)
            if not data:
                break
            typed += data
        if 3 in ready:
            data = os.read(3, 4096)
            if not data:
                readers.remove(3)
            *lines, sizes = (sizes + data).split(b"\n")
            if lines:
                resize(fd, *map(int, lines[-1].split()))
        if writable:
            try:
                typed = typed[os.write(fd, typed):]
            except BlockingIOError:
                pass
            except OSError:
                break
    os.close(fd)  # tells the programs in it that the terminal is gone
    for _ in range(40):
        ended, status = os.waitpid(pid, os.WNOHANG)
        if ended:
            sys.exit(max(0, os.waitstatus_to_exitcode(status)))
        time.sleep(0.05)
    os.kill(pid, signal.SIGKILL)


try:
    main()
except (BrokenPipeError, KeyboardInterrupt):
    pass

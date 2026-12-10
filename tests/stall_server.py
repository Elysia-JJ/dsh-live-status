"""测试用：发送 1MB → 静默 150 秒 → 继续发送剩余部分（模拟网络中断后恢复）。

用法：python stall_server.py <port> [silence_seconds]
"""
import socket
import sys
import time

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8733
SILENCE = int(sys.argv[2]) if len(sys.argv) > 2 else 150
CHUNK = b'x' * (64 * 1024)
FIRST = 1024 * 1024
REST = 8 * 1024 * 1024

srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
srv.bind(('127.0.0.1', PORT))
srv.listen(4)
print('stall server on', PORT, 'silence', SILENCE, flush=True)

while True:
    conn, _ = srv.accept()
    try:
        conn.recv(65536)
        conn.sendall(b'HTTP/1.1 200 OK\r\nContent-Length: %d\r\nContent-Type: application/octet-stream\r\n\r\n' % (FIRST + REST))
        sent = 0
        while sent < FIRST:
            conn.sendall(CHUNK)
            sent += len(CHUNK)
            time.sleep(0.01)
        print('sent 1MB at', time.strftime('%H:%M:%S'), '-> silence', SILENCE, 's', flush=True)
        time.sleep(SILENCE)
        print('resume at', time.strftime('%H:%M:%S'), flush=True)
        while sent < FIRST + REST:
            conn.sendall(CHUNK)
            sent += len(CHUNK)
            time.sleep(0.08)
        print('done at', time.strftime('%H:%M:%S'), flush=True)
    except Exception as e:  # noqa: BLE001
        print('conn error', e, flush=True)
    finally:
        try:
            conn.close()
        except Exception:  # noqa: BLE001
            pass

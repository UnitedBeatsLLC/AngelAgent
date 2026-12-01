#!/usr/bin/env python3
"""Relay Cloud Hypervisor's Unix-socket API to TCP for the Windows backend.

Cloud Hypervisor exposes its REST API on a Unix socket. AngelAgent runs on
Windows in this dev topology, so this tiny relay listens on TCP 8088 inside
WSL and forwards each connection to the API socket. Bind stays inside WSL;
WSL localhost forwarding makes it reachable as 127.0.0.1:8088 on Windows.
"""
import os
import socket
import threading

TCP_HOST = os.environ.get("CH_RELAY_HOST", "0.0.0.0")
TCP_PORT = int(os.environ.get("CH_RELAY_PORT", "8088"))
UNIX_SOCKET = os.environ.get("CH_API_SOCKET", os.path.expanduser("~/vmtest/ch-api.sock"))


def pump(src, dst):
    try:
        while True:
            data = src.recv(65536)
            if not data:
                break
            dst.sendall(data)
    except OSError:
        pass
    finally:
        try:
            dst.shutdown(socket.SHUT_WR)
        except OSError:
            pass


def handle(client):
    upstream = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        upstream.connect(UNIX_SOCKET)
        threading.Thread(target=pump, args=(client, upstream), daemon=True).start()
        pump(upstream, client)
    except OSError:
        pass
    finally:
        client.close()
        upstream.close()


server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
server.bind((TCP_HOST, TCP_PORT))
server.listen(32)
print(f"ch-relay listening on {TCP_HOST}:{TCP_PORT} -> {UNIX_SOCKET}", flush=True)
while True:
    conn, _ = server.accept()
    threading.Thread(target=handle, args=(conn,), daemon=True).start()

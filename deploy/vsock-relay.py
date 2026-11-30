#!/usr/bin/env python3
"""Relay the guest agent's virtio-vsock endpoint to TCP for Windows.

Cloud Hypervisor's vsock device exposes a host Unix socket; connecting to
it and sending "CONNECT <port>" bridges to the guest's vsock listener
(Firecracker-style handshake). This relay accepts TCP connections on 8089,
performs that handshake toward the guest agent port, then forwards bytes.
"""
import os
import socket
import threading

TCP_HOST = os.environ.get("VSOCK_RELAY_HOST", "0.0.0.0")
TCP_PORT = int(os.environ.get("VSOCK_RELAY_PORT", "8089"))
VSOCK_SOCKET = os.environ.get("CH_VSOCK_SOCKET", os.path.expanduser("~/vmtest/vsock.sock"))
GUEST_PORT = int(os.environ.get("CH_GUEST_PORT", "1025"))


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
        upstream.connect(VSOCK_SOCKET)
        upstream.sendall(f"CONNECT {GUEST_PORT}\n".encode())
        response = b""
        while b"\n" not in response:
            chunk = upstream.recv(128)
            if not chunk:
                raise OSError("vsock handshake closed")
            response += chunk
        if not response.startswith(b"OK"):
            raise OSError(f"vsock handshake rejected: {response!r}")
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
print(f"vsock-relay listening on {TCP_HOST}:{TCP_PORT} -> {VSOCK_SOCKET} port {GUEST_PORT}", flush=True)
while True:
    conn, _ = server.accept()
    threading.Thread(target=handle, args=(conn,), daemon=True).start()

#!/usr/bin/env python3
"""AngelAgent VM supervisor (runs inside WSL).

One Cloud Hypervisor process per user: its own API socket, vsock socket,
serial log, and persistent ext4 disk under ~/vmtest/users/. This service
(TCP 8090) creates/destroys those VMMs, proxies their REST API over HTTP
for the Windows backend, and spawns one vsock TCP relay per VM so the
Windows side can reach each guest agent.

Endpoints:
  POST   /vms                 {userId, cpus?, memoryMb?} -> VM record
  GET    /vms                 -> [VM records]
  DELETE /vms/<userId>        -> shutdown + delete + kill VMM and relay
  ANY    /vms/<userId>/api/<rest>  -> proxied to that VM's Unix API socket

Guest assets come from deploy/guest/build-guest-assets.py (~/vmtest).
"""
import json
import os
import socket
import subprocess
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


def _int(value, default=0):
    """Tolerant integer parse: malformed input falls back instead of raising."""
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def _open_log(path):
    """Open a log file, or fall back to discarding output if that fails."""
    try:
        return open(path, "w")
    except OSError:
        return subprocess.DEVNULL


# POSIX-only script (runs inside WSL); resolve AF_UNIX via getattr so strict
# type checkers do not reject it, and fail loudly if it is genuinely absent.
_AF_UNIX: int = getattr(socket, "AF_UNIX", -1)
if _AF_UNIX < 0:
    raise SystemExit("vm-supervisor requires POSIX AF_UNIX sockets (run inside WSL)")

BASE = os.path.expanduser("~/vmtest")
USERS_DIR = os.path.join(BASE, "users")
KERNEL = os.path.join(BASE, "vmlinux-ch")
INITRAMFS = os.path.join(BASE, "initramfs-agent.cpio.gz")
HYPERVISOR = os.path.join(BASE, "cloud-hypervisor")
RELAY = "/mnt/c/Users/hyper/workspace/AngelAgent/deploy/vsock-relay.py"
PORT = _int(os.environ.get("VM_SUPERVISOR_PORT"), 8090)
FIRST_GUEST_PORT = 19000

vms = {}  # userId -> record dict
lock = threading.Lock()

# Every value below arrives from an HTTP request body or URL on a socket bound to
# 0.0.0.0, so none of them may address a path outside their own cell. Two
# snapshot layouts are legitimate and whitelisted: this supervisor's own
# ~/vmtest/users/<user>-snaps tree, and the backend's /var/lib/angelagent tree.
SNAPSHOT_ROOTS = (os.path.expanduser("~/vmtest"), "/var/lib/angelagent")


def safe_segment(value, what):
    """Accept a single path segment only: no separators, no '.', no '..'."""
    value = str(value or "")
    if (not value or value in (".", "..") or os.path.basename(value) != value
            or "/" in value or "\\" in value):
        raise RuntimeError(f"invalid {what}: {value!r}")
    return value


def safe_snapshot_path(paths, snapshot, what="snapshot"):
    """Resolve a snapshot reference that is guaranteed to stay in its root.

    `snapshot` is either a bare name (kept under the per-user snaps dir) or a
    `file://` URL (kept under SNAPSHOT_ROOTS). The resolved path is checked
    against its root after normalisation, so a value like '../../etc' or
    'file:///etc' cannot escape and become an arbitrary directory create or
    an arbitrary restore source.
    """
    if snapshot.startswith("file://"):
        raw = snapshot[len("file://"):]
        # This supervisor is POSIX-only (WSL), so require a POSIX-absolute path
        # explicitly rather than os.path.isabs, whose answer varies by host.
        if not raw.startswith("/") or "\x00" in raw:
            raise RuntimeError(f"invalid {what}: {snapshot!r}")
        candidate = os.path.realpath(raw)
        roots = tuple(os.path.realpath(r) for r in SNAPSHOT_ROOTS)
    else:
        name = safe_segment(snapshot, what)
        candidate = os.path.realpath(os.path.join(paths["snaps"], name))
        roots = (os.path.realpath(paths["snaps"]),)
    if not any(candidate == root or candidate.startswith(root + os.sep) for root in roots):
        raise RuntimeError(f"{what} escapes its snapshot root: {snapshot!r}")
    return candidate


def user_paths(user_id):
    user_id = safe_segment(user_id, "userId")
    return {
        "api_sock": os.path.join(USERS_DIR, f"{user_id}.sock"),
        "vsock_sock": os.path.join(USERS_DIR, f"{user_id}-vsock.sock"),
        "serial": os.path.join(USERS_DIR, f"{user_id}.log"),
        "disk": os.path.join(USERS_DIR, f"{user_id}.img"),
        "snaps": os.path.join(USERS_DIR, f"{user_id}-snaps"),
    }


def ensure_disk(path):
    if os.path.exists(path):
        return
    subprocess.run(["dd", "if=/dev/zero", f"of={path}", "bs=1M", "count=32"], check=True, capture_output=True)
    subprocess.run(["mkfs.ext4", "-F", path], check=True, capture_output=True)


def unix_http(sock_path, method, path, body=None):
    conn = socket.socket(_AF_UNIX, socket.SOCK_STREAM)
    conn.settimeout(20)
    conn.connect(sock_path)
    payload = json.dumps(body).encode() if body is not None else b""
    # Cloud Hypervisor rejects a JSON Content-Type on bodyless lifecycle
    # calls (vm.pause/vm.resume return 400), so only declare a body when
    # there actually is one - matching what curl sends.
    body_headers = f"Content-Type: application/json\r\nContent-Length: {len(payload)}\r\n" if body is not None else ""
    # No Connection: close either: Cloud Hypervisor's tiny-http rejects it
    # on bodyless lifecycle calls (400 where curl succeeds).
    request = (
        f"{method} {path} HTTP/1.1\r\nHost: localhost\r\n{body_headers}\r\n"
    ).encode() + payload
    conn.sendall(request)
    # Read headers first, then exactly Content-Length bytes (Cloud
    # Hypervisor may keep the connection alive, so reading to EOF hangs).
    data = b""
    while b"\r\n\r\n" not in data:
        chunk = conn.recv(65536)
        if not chunk:
            break
        data += chunk
    head, _, rest = data.partition(b"\r\n\r\n")
    status = _int(head.split(b" ")[1], 502) if b" " in head else 502
    length = 0
    for line in head.decode(errors="replace").split("\r\n")[1:]:
        if line.lower().startswith("content-length:"):
            length = _int(line.split(":", 1)[1].strip(), 0)
    body = rest
    while len(body) < length:
        chunk = conn.recv(65536)
        if not chunk:
            break
        body += chunk
    conn.close()
    return status, body[:length]


def public_record(record):
    return {k: record[k] for k in ("userId", "guestPort", "pid", "apiSocket", "vsockSocket", "serialLog", "disk", "status")}


def create_vm(user_id, cpus=1, memory_mb=512):
    with lock:
        if user_id in vms:
            return public_record(vms[user_id])
        try:
            os.makedirs(USERS_DIR, exist_ok=True)
        except OSError as exc:
            raise RuntimeError(f"cannot create {USERS_DIR}: {exc}") from exc
        paths = user_paths(user_id)
        ensure_disk(paths["disk"])
        for key in ("api_sock", "vsock_sock"):
            if os.path.exists(paths[key]):
                try:
                    os.remove(paths[key])
                except OSError:
                    pass
        process = subprocess.Popen(
            [HYPERVISOR, "--api-socket", paths["api_sock"]],
            stdout=_open_log(os.path.join(USERS_DIR, f"{user_id}-vmm.log")),
            stderr=subprocess.STDOUT,
        )
        # allocate a guest relay port deterministically above the base
        guest_port = FIRST_GUEST_PORT + len(vms) + 1
        while any(r["guestPort"] == guest_port for r in vms.values()):
            guest_port += 1
        relay_env = {**os.environ, "CH_VSOCK_SOCKET": paths["vsock_sock"], "VSOCK_RELAY_PORT": str(guest_port)}
        relay = subprocess.Popen(
            ["python3", RELAY], env=relay_env,
            stdout=_open_log(os.path.join(USERS_DIR, f"{user_id}-relay.log")),
            stderr=subprocess.STDOUT,
        )
        record = {
            "userId": user_id, "guestPort": guest_port, "pid": process.pid,
            "apiSocket": paths["api_sock"], "vsockSocket": paths["vsock_sock"],
            "serialLog": paths["serial"], "disk": paths["disk"], "status": "api-up",
            "_process": process, "_relay": relay, "_paths": paths,
        }
        vms[user_id] = record
        # wait for the API socket, then create + boot the VM
        for _ in range(50):
            if os.path.exists(paths["api_sock"]):
                break
            threading.Event().wait(0.2)
        config = {
            "cpus": {"boot_vcpus": cpus, "max_vcpus": cpus},
            "memory": {"size": memory_mb * 1024 * 1024, "shared": False},
            "payload": {"kernel": KERNEL, "initramfs": INITRAMFS,
                        "cmdline": "console=ttyS0 rdinit=/init root=/dev/ram0"},
            "disks": [{"path": paths["disk"], "readonly": False}],
            "serial": {"mode": "File", "file": paths["serial"]},
            "console": {"mode": "Off"},
            "vsock": {"cid": 3, "socket": paths["vsock_sock"]},
            "net": [],
        }
        status, _ = unix_http(paths["api_sock"], "PUT", "/api/v1/vm.create", config)
        if status >= 400:
            raise RuntimeError(f"vm.create failed: HTTP {status}")
        status, _ = unix_http(paths["api_sock"], "PUT", "/api/v1/vm.boot")
        if status >= 400:
            raise RuntimeError(f"vm.boot failed: HTTP {status}")
        record["status"] = "running"
        return public_record(record)


def restore_vm(user_id, snapshot):
    record = vms.get(user_id)
    if not record:
        return None
    paths = record["_paths"]
    snapshot_dir = safe_snapshot_path(paths, snapshot)
    source_url = f"file://{snapshot_dir}"
    if not os.path.isdir(snapshot_dir):
        raise RuntimeError(f"snapshot not found: {snapshot_dir}")
    # Restore replaces the VM inside the same VMM: shut down and delete the
    # current VM, restore from the snapshot (which recreates it paused),
    # then resume it. No vm.create/vm.boot: vm.restore builds the VM from
    # the snapshot's stored config.json.
    for method, path in (("PUT", "/api/v1/vm.shutdown"), ("PUT", "/api/v1/vm.delete")):
        try:
            unix_http(record["apiSocket"], method, path)
        except OSError:
            pass
    status, body = unix_http(record["apiSocket"], "PUT", "/api/v1/vm.restore", {"source_url": source_url})
    if status >= 400:
        raise RuntimeError(f"vm.restore failed: HTTP {status}: {body[:200]!r}")
    status, body = unix_http(record["apiSocket"], "PUT", "/api/v1/vm.resume")
    if status >= 400:
        raise RuntimeError(f"vm.resume failed: HTTP {status}: {body[:200]!r}")
    record["status"] = "running"
    return {"restored": snapshot, "destination": snapshot_dir, "userId": user_id}


def delete_vm(user_id):
    with lock:
        record = vms.pop(user_id, None)
    if not record:
        return None
    try:
        unix_http(record["apiSocket"], "PUT", "/api/v1/vm.shutdown")
    except OSError:
        pass
    try:
        unix_http(record["apiSocket"], "PUT", "/api/v1/vm.delete")
    except OSError:
        pass
    for proc_key in ("_relay", "_process"):
        proc = record.get(proc_key)
        if proc:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except Exception:
                proc.kill()
    return {"deleted": user_id}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    def _json(self, status, obj):
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _body(self):
        length = _int(self.headers.get("Content-Length"), 0)
        raw = self.rfile.read(length) if length else b""
        # Empty stays None (not {}): Cloud Hypervisor rejects a JSON body on
        # bodyless lifecycle calls like vm.pause (400 where curl succeeds).
        try:
            return json.loads(raw) if raw else None
        except ValueError:
            raise RuntimeError("invalid JSON body")

    def do_GET(self):
        if self.path == "/vms":
            return self._json(200, [public_record(r) for r in vms.values()])
        return self._json(404, {"error": "not found"})

    def do_POST(self):
        parts = self.path.strip("/").split("/")
        if len(parts) == 3 and parts[0] == "vms" and parts[2] == "restore":
            try:
                body = self._body() or {}
                result = restore_vm(parts[1], str(body.get("snapshot") or ""))
                return self._json(200 if result else 404, result or {"error": "vm not found"})
            except Exception as exc:
                return self._json(500, {"error": str(exc)})
        if self.path == "/vms":
            try:
                body = self._body() or {}
                record = create_vm(str(body["userId"]), int(body.get("cpus", 1)), int(body.get("memoryMb", 512)))
                return self._json(201, record)
            except Exception as exc:  # surfaced to the Windows client verbatim
                return self._json(500, {"error": str(exc)})
        return self._route_api()

    def do_PUT(self):
        return self._route_api()

    def do_DELETE(self):
        parts = self.path.strip("/").split("/")
        if len(parts) == 2 and parts[0] == "vms":
            result = delete_vm(parts[1])
            return self._json(200 if result else 404, result or {"error": "vm not found"})
        return self._json(404, {"error": "not found"})

    def _route_api(self):
        parts = self.path.strip("/").split("/")
        if len(parts) >= 3 and parts[0] == "vms":
            record = vms.get(parts[1])
            if not record:
                return self._json(404, {"error": "vm not found"})
            # Route shape: /vms/<user>/api/<real CH path>; drop the literal
            # 'api' segment so the CH path is not doubled (/api/api/v1/...).
            rest = parts[3:] if len(parts) > 2 and parts[2] == "api" else parts[2:]
            api_path = "/" + "/".join(rest)
            body = self._body() if self.command in ("POST", "PUT") else None
            if api_path.endswith("/vm.snapshot") and body and body.get("destination_url", "").startswith("file://"):
                # Cloud Hypervisor requires the snapshot destination to be an
                # existing directory; create it host-side before forwarding.
                # The destination is request-controlled, so resolve it through
                # safe_snapshot_path before touching the filesystem.
                try:
                    os.makedirs(safe_snapshot_path(record["_paths"], body["destination_url"], "destination_url"), exist_ok=True)
                except OSError as exc:
                    raise RuntimeError(f"cannot create snapshot dir: {exc}") from exc
            try:
                status, response = unix_http(record["apiSocket"], self.command, api_path, body)
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(response)))
                self.end_headers()
                self.wfile.write(response)
                return
            except OSError as exc:
                return self._json(502, {"error": str(exc)})
        return self._json(404, {"error": "not found"})


if __name__ == "__main__":
    try:
        os.makedirs(USERS_DIR, exist_ok=True)
    except OSError as exc:
        raise SystemExit(f"cannot create {USERS_DIR}: {exc}")
    print(f"vm-supervisor listening on 0.0.0.0:{PORT} (assets {BASE})", flush=True)
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()

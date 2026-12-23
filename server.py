"""
KBPL Season 1 — Wireless Live Sync Server (Zero dependencies, pure Python 3)
Syncs Desktop, Mobile Phone, Smart TV, and OBS Studio Browser Source in real time over Wi-Fi!
Also auto-saves auction state to auction_state.json so nothing is ever lost on refresh/restart.
"""
import json
import mimetypes
import os
import queue
import socket
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

PORT = 8080
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
STATE_FILE = os.path.join(BASE_DIR, "auction_state.json")

_lock = threading.Lock()
_clients = []  # list of queue.Queue
_state_json = None


def get_lan_ip():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return "127.0.0.1"


def load_saved_state():
    global _state_json
    if os.path.exists(STATE_FILE):
        try:
            with open(STATE_FILE, "r", encoding="utf-8") as f:
                raw = f.read().strip()
                if raw:
                    json.loads(raw)  # validate
                    _state_json = raw
                    print(f"[KBPL] Restored saved auction state from {STATE_FILE}")
        except Exception as e:
            print(f"[KBPL] Could not load saved state: {e}")


def broadcast(payload_str):
    dead = []
    with _lock:
        for q in _clients:
            try:
                q.put_nowait(payload_str)
            except Exception:
                dead.append(q)
        for q in dead:
            if q in _clients:
                _clients.remove(q)


class KBPLHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=BASE_DIR, **kwargs)

    def log_message(self, fmt, *args):
        # Quiet normal static polling logs; keep errors visible
        if args and str(args[1]).startswith(("4", "5")):
            super().log_message(fmt, *args)

    def _send_json(self, code, body_bytes):
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Content-Length", str(len(body_bytes)))
        self.end_headers()
        self.wfile.write(body_bytes)

    def do_OPTIONS(self):
        self._send_json(204, b"")

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/api/state":
            with _lock:
                data = _state_json.encode("utf-8") if _state_json else b"null"
            self._send_json(200, data)
            return

        if path == "/api/info":
            ip = get_lan_ip()
            info = json.dumps({"lanIp": ip, "port": PORT, "sync": True}).encode("utf-8")
            self._send_json(200, info)
            return

        if path == "/api/events":
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Connection", "keep-alive")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()

            q = queue.Queue(maxsize=20)
            with _lock:
                _clients.append(q)
                initial = _state_json

            try:
                # Immediately push connected heartbeat + current state
                self.wfile.write(b": connected\n\n")
                if initial:
                    self.wfile.write(f"data: {json.dumps({'type': 'STATE_UPDATE', 'ts': time.time()})}\n\n".encode("utf-8"))
                self.wfile.flush()

                while True:
                    try:
                        msg = q.get(timeout=15)
                        self.wfile.write(f"data: {msg}\n\n".encode("utf-8"))
                        self.wfile.flush()
                    except queue.Empty:
                        self.wfile.write(b": keepalive\n\n")
                        self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, OSError):
                pass
            finally:
                with _lock:
                    if q in _clients:
                        _clients.remove(q)
            return

        # Prevent caching of HTML/JS so edits always show immediately
        super().do_GET()

    def end_headers(self):
        if not self.path.startswith("/api/"):
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def do_POST(self):
        global _state_json
        path = urlparse(self.path).path
        if path == "/api/state":
            try:
                length = int(self.headers.get("Content-Length", "0"))
                raw = self.rfile.read(length).decode("utf-8")
                parsed = json.loads(raw)
                if not isinstance(parsed, dict) or "players" not in parsed or "teams" not in parsed:
                    self._send_json(400, b'{"ok":false,"error":"Invalid state"}')
                    return
                with _lock:
                    _state_json = raw
                    tmp = STATE_FILE + ".tmp"
                    with open(tmp, "w", encoding="utf-8") as f:
                        f.write(raw)
                    os.replace(tmp, STATE_FILE)
                ts = parsed.get("auction", {}).get("updatedAt", int(time.time() * 1000))
                broadcast(json.dumps({"type": "STATE_UPDATE", "ts": ts}))
                self._send_json(200, b'{"ok":true}')
            except Exception as e:
                self._send_json(500, json.dumps({"ok": False, "error": str(e)}).encode("utf-8"))
            return

        self._send_json(404, b'{"ok":false,"error":"Not found"}')


if __name__ == "__main__":
    mimetypes.add_type("application/javascript", ".js")
    load_saved_state()
    lan_ip = get_lan_ip()
    print("=" * 60)
    print("  KBPL SEASON 1 — WIRELESS LIVE AUCTION SERVER RUNNING!")
    print("=" * 60)
    print(f"  Desktop Hub    : http://localhost:{PORT}/index.html")
    print(f"  Mobile Control : http://{lan_ip}:{PORT}/control.html")
    print(f"  Smart TV Screen: http://{lan_ip}:{PORT}/display.html")
    print(f"  OBS Overlay    : http://localhost:{PORT}/overlay.html")
    print("=" * 60)
    print("  Keep this window open during the auction. Press Ctrl+C to stop.\n")
    server = ThreadingHTTPServer(("0.0.0.0", PORT), KBPLHandler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n[KBPL] Server stopped.")

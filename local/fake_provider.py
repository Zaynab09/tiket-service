"""Учебная имитация платёжного сервиса для запуска без сервера. Настоящих денег нет."""
import json
import os
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

TOKEN = os.environ["TEAM_TOKEN"]
CALLBACK = os.environ.get("CALLBACK_URL", "http://api:8000") + "/webhooks/payment"
FILE = Path("/data/payments.json")
LOCK = threading.RLock()
PAYMENTS: list[dict] = json.loads(FILE.read_text()) if FILE.exists() else []


def save() -> None:
    temporary = FILE.with_suffix(".tmp")
    temporary.write_text(json.dumps(PAYMENTS))
    os.replace(temporary, FILE)


def settle(payment: dict) -> None:
    time.sleep(3)
    with LOCK:
        payment["status"] = "succeeded"
        save()
        body = json.dumps(payment).encode()
    for _ in range(5):
        request = urllib.request.Request(CALLBACK, body, {
            "Content-Type": "application/json", "X-Team-Token": TOKEN})
        try:
            with urllib.request.urlopen(request, timeout=10) as response:
                print("webhook", payment["payment_id"], response.status, flush=True)
                return
        except OSError as error:  # Остальное найдёт сверка API.
            print("webhook", payment["payment_id"], error, flush=True)
            time.sleep(3)


class Handler(BaseHTTPRequestHandler):
    def reply(self, status: int, body: object) -> None:
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:
        if self.headers.get("X-Team-Token") != TOKEN:
            return self.reply(401, {})
        order = parse_qs(urlsplit(self.path).query).get("order_id", [""])[0]
        with LOCK:
            found = [dict(p) for p in PAYMENTS if p["order_id"] == order]
        self.reply(200, found)

    def do_POST(self) -> None:
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or "{}")
        if self.headers.get("X-Team-Token") != TOKEN:
            return self.reply(401, {})
        with LOCK:
            if self.path == "/payments":
                payment = {"payment_id": f"p-{len(PAYMENTS) + 1}", "order_id": body["order_id"],
                           "amount": body["amount"], "status": "processing"}
                PAYMENTS.append(payment)
                save()
                answer = dict(payment)
                threading.Thread(target=settle, args=(payment,), daemon=True).start()
                return self.reply(201, answer)
            payment = next((p for p in PAYMENTS if p["payment_id"] == body.get("payment_id")), None)
            if self.path != "/refunds" or payment is None:
                return self.reply(404, {})
            if payment["status"] != "succeeded":
                return self.reply(409, {})
            payment["status"] = "refunded"
            save()
            self.reply(201, dict(payment))

    def log_message(self, *args: object) -> None:
        pass


for unfinished in [p for p in PAYMENTS if p["status"] == "processing"]:
    threading.Thread(target=settle, args=(unfinished,), daemon=True).start()
ThreadingHTTPServer(("0.0.0.0", 9000), Handler).serve_forever()

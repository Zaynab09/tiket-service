"""Controllable payment service for tests. It follows section 4 of the assignment and can misbehave."""
import json
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

import httpx


class FakePayments:
    def __init__(self, token: str) -> None:
        self.token = token
        self.lock = threading.Lock()
        self.payments: list[dict] = []
        self.creates: list[str] = []
        self.refunds: list[str] = []
        self.excess_refunds: list[str] = []
        self.hook_statuses: list[int] = []
        self.callback = ""
        # Each hook receives the call number (from 0) and names what to do.
        self.on_create: Callable[[int], str] = lambda n: "ok"  # ok, 500, 400, 500_after, drop_after
        self.on_refund: Callable[[int], str] = lambda n: "ok"  # ok, 500, drop_after
        self.outcome: Callable[[int], str | None] = lambda n: None  # final status, None: processing
        self.webhooks: Callable[[int], int] = lambda n: 1  # how many times to deliver the result
        self.before_result: Callable[[int], object] = lambda n: None  # may block the result
        self.create_delay = 0.0
        self.listing_fails = False
        self.hide_payments = False
        self.stale_refunds = False
        self.stale_reads = 0
        self.empty_reads: list[float] = []

    def of(self, order_id: str) -> list[dict]:
        with self.lock:
            return [dict(p) for p in self.payments if p["order_id"] == order_id]

    def add(self, order_id: str, status: str, amount: int = 100) -> dict:
        with self.lock:
            payment = {"payment_id": f"p-{len(self.payments) + 1}", "order_id": order_id,
                       "amount": amount, "status": status}
            self.payments.append(payment)
            return payment

    def settle(self, payment: dict, status: str, times: int = 1) -> None:
        with self.lock:
            payment["status"] = status
            body = dict(payment)
        for _ in range(times):
            response = httpx.post(self.callback + "/webhooks/payment", json=body, timeout=30,
                                  headers={"X-Team-Token": self.token}, trust_env=False)
            self.hook_statuses.append(response.status_code)

    def _finish_later(self, payment: dict, number: int) -> None:
        self.before_result(number)
        self.settle(payment, self.outcome(number), self.webhooks(number))

    def create(self, order_id: str, amount: int) -> tuple[int, dict | None]:
        with self.lock:
            number = len(self.creates)
            self.creates.append(order_id)
        action = self.on_create(number)
        if action in ("500", "400"):
            return int(action), {}
        payment = self.add(order_id, "processing", amount)
        if self.outcome(number) is not None:
            threading.Thread(target=self._finish_later, args=(payment, number), daemon=True).start()
        time.sleep(self.create_delay)
        return {"ok": 201, "500_after": 500, "drop_after": 0}[action], payment

    def refund(self, payment_id: str) -> tuple[int, dict | None]:
        with self.lock:
            number = len(self.refunds)
            self.refunds.append(payment_id)
            action = self.on_refund(number)
            if action in ("500", "202"):
                return int(action), {}
            payment = next(p for p in self.payments if p["payment_id"] == payment_id)
            if payment["status"] != "succeeded":
                self.excess_refunds.append(payment_id)
                return 409, {}
            payment["status"] = "refunded"
            code = {"ok": 201, "drop_after": 0, "500_after": 500}[action]
            return code, dict(payment)


@contextmanager
def running(fake: FakePayments) -> Iterator[str]:
    class Handler(BaseHTTPRequestHandler):
        def reply(self, status: int, body: object) -> None:
            if status == 0:  # The work is done, but the client never learns about it.
                self.close_connection = True
                return
            data = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def handle_any(self) -> None:
            url = urlsplit(self.path)
            size = int(self.headers.get("Content-Length", 0))
            body = json.loads(self.rfile.read(size)) if size else {}
            if self.headers.get("X-Team-Token") != fake.token:
                self.reply(401, {})
            elif self.command == "GET":
                order = parse_qs(url.query)["order_id"][0]
                if fake.listing_fails:
                    self.reply(500, {})
                elif fake.hide_payments:
                    fake.empty_reads.append(time.monotonic())
                    self.reply(200, [])
                else:
                    snapshot = fake.of(order)
                    if fake.stale_refunds:
                        for payment in snapshot:
                            if payment["status"] == "refunded":
                                payment["status"] = "succeeded"
                                fake.stale_reads += 1
                    self.reply(200, snapshot)
            elif url.path == "/payments":
                self.reply(*fake.create(body["order_id"], body["amount"]))
            else:
                self.reply(*fake.refund(body["payment_id"]))

        do_GET = do_POST = handle_any

        def log_message(self, *args: object) -> None:
            pass

    class Server(ThreadingHTTPServer):
        daemon_threads = True
        request_queue_size = 256

    httpd = Server(("127.0.0.1", 0), Handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    try:
        yield f"http://127.0.0.1:{httpd.server_port}"
    finally:
        httpd.shutdown()
        httpd.server_close()

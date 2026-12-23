"""All SQL of the service. A payment row is also the outbox for its webhook."""
import json
import os
import sqlite3
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from uuid import uuid4

SCHEMA = """
CREATE TABLE IF NOT EXISTS payments (
    payment_id     TEXT PRIMARY KEY,
    order_id       TEXT NOT NULL,
    amount         TEXT NOT NULL,                 -- JSON number: 100 stays 100, not 100.0
    status         TEXT NOT NULL,
    created_at     REAL NOT NULL,
    webhook        TEXT NOT NULL DEFAULT 'none',  -- none / waiting / delivered / failed
    webhook_status TEXT,                          -- result to send, a later refund keeps it
    attempts       INTEGER NOT NULL DEFAULT 0,
    next_attempt   REAL
);
CREATE INDEX IF NOT EXISTS payments_order ON payments (order_id);
CREATE INDEX IF NOT EXISTS payments_status ON payments (status, created_at);
CREATE INDEX IF NOT EXISTS payments_webhook ON payments (webhook, next_attempt);
"""

# The new status and the webhook to send are written by one statement: a killed
# process cannot keep one and lose the other. Only 'processing' can be settled.
SETTLE = """UPDATE payments SET status = :result, webhook = 'waiting', webhook_status = :result,
            next_attempt = :now WHERE status = 'processing' AND """


class PaymentNotFound(Exception):
    pass


class WrongStatus(Exception):
    pass


def public(row: sqlite3.Row) -> dict:
    return {"payment_id": row["payment_id"], "order_id": row["order_id"],
            "amount": json.loads(row["amount"]), "status": row["status"]}


class Storage:
    def __init__(self, path: str) -> None:
        self.path = path

    def init(self) -> None:
        os.makedirs(os.path.dirname(os.path.abspath(self.path)), exist_ok=True)
        db = sqlite3.connect(self.path, timeout=10)
        try:
            db.execute("PRAGMA journal_mode=WAL")  # readers do not block the writer
            db.executescript(SCHEMA)
        finally:
            db.close()

    @contextmanager
    def _db(self, write: bool = False):
        # One connection per operation: FastAPI runs requests in different threads.
        db = sqlite3.connect(self.path, timeout=10, isolation_level=None)
        db.row_factory = sqlite3.Row
        try:
            # IMMEDIATE takes the write lock first, so read-then-update cannot interleave.
            db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            yield db
            db.execute("COMMIT")
        finally:
            db.close()  # an unfinished transaction is rolled back

    @staticmethod
    def _get(db: sqlite3.Connection, payment_id: str) -> sqlite3.Row | None:
        return db.execute("SELECT * FROM payments WHERE payment_id = ?", (payment_id,)).fetchone()

    @staticmethod
    def _shown(db: sqlite3.Connection, order_id: str) -> sqlite3.Row | None:
        """The payment of a booking that the checkout page works with."""
        return db.execute(
            """SELECT * FROM payments WHERE order_id = ?
               ORDER BY status = 'succeeded' DESC, status = 'processing' DESC,
                        created_at DESC, rowid DESC LIMIT 1""", (order_id,)).fetchone()

    def create(self, order_id: str, amount: int | float) -> dict:
        payment_id = "p-" + uuid4().hex
        with self._db(write=True) as db:
            db.execute("INSERT INTO payments (payment_id, order_id, amount, status, created_at)"
                       " VALUES (?, ?, ?, 'processing', ?)",
                       (payment_id, order_id, json.dumps(amount), time.time()))
            return public(self._get(db, payment_id))

    def list_order(self, order_id: str) -> list[dict]:
        with self._db() as db:
            rows = db.execute("SELECT * FROM payments WHERE order_id = ?"
                              " ORDER BY created_at, rowid", (order_id,)).fetchall()
        return [public(row) for row in rows]

    def shown(self, order_id: str) -> dict | None:
        with self._db() as db:
            row = self._shown(db, order_id)
        return public(row) if row else None

    def settle(self, order_id: str, result: str) -> dict:
        """Pay or cancel. A booking that is already paid cannot be paid a second time."""
        with self._db(write=True) as db:
            row = self._shown(db, order_id)
            if row is None:
                raise PaymentNotFound
            changed = db.execute(SETTLE + "payment_id = :id",
                                 {"result": result, "now": time.time(), "id": row["payment_id"]})
            if changed.rowcount != 1:
                raise WrongStatus
            return public(self._get(db, row["payment_id"]))

    def settle_older(self, age: float, result: str) -> int:
        """Expiry (result 'failed') and auto confirmation (result 'succeeded')."""
        now = time.time()
        with self._db(write=True) as db:
            return db.execute(SETTLE + "created_at <= :limit",
                              {"result": result, "now": now, "limit": now - age}).rowcount

    def refund(self, payment_id: str) -> dict:
        with self._db(write=True) as db:
            changed = db.execute("UPDATE payments SET status = 'refunded'"
                                 " WHERE payment_id = ? AND status = 'succeeded'", (payment_id,))
            row = self._get(db, payment_id)
            if row is None:
                raise PaymentNotFound
            if changed.rowcount != 1:
                raise WrongStatus
            return public(row)

    def journal(self) -> list[dict]:
        with self._db() as db:
            rows = db.execute("SELECT * FROM payments ORDER BY created_at DESC, rowid DESC"
                              " LIMIT 100").fetchall()
        return [public(row) | {
            "created_at": datetime.fromtimestamp(row["created_at"], timezone.utc).isoformat(),
            "webhook": row["webhook"]} for row in rows]

    def due_webhooks(self, busy: set[str], limit: int) -> list[dict]:
        with self._db() as db:
            rows = db.execute("SELECT * FROM payments WHERE webhook = 'waiting'"
                              " AND next_attempt <= ? ORDER BY next_attempt LIMIT ?",
                              (time.time(), limit + len(busy))).fetchall()
        due = [public(row) | {"status": row["webhook_status"], "attempts": row["attempts"]}
               for row in rows if row["payment_id"] not in busy]
        return due[:limit]

    def record_attempt(self, payment_id: str, webhook: str, next_attempt: float) -> None:
        with self._db(write=True) as db:
            db.execute("UPDATE payments SET webhook = ?, attempts = attempts + 1, next_attempt = ?"
                       " WHERE payment_id = ? AND webhook = 'waiting'",
                       (webhook, next_attempt, payment_id))

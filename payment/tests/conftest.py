import json
import sys
import threading
import time
from pathlib import Path

# The shop has its own package "app": this one must be found first.
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import httpx
import pytest
from fastapi.testclient import TestClient

from app.main import Settings, create_app

TOKEN = "secret-team-token-123"
AUTH = {"X-Team-Token": TOKEN}


class Shop:
    """Fake webhook receiver. Answers with `codes` in order, then with `code`."""

    def __init__(self):
        self.code, self.codes, self.calls = 200, [], []
        self.lock = threading.Lock()

    def __call__(self, request: httpx.Request) -> httpx.Response:
        with self.lock:
            self.calls.append((request.headers.get("x-team-token"), json.loads(request.content)))
            return httpx.Response(self.codes.pop(0) if self.codes else self.code)


@pytest.fixture
def shop():
    return Shop()


@pytest.fixture
def static_dir(tmp_path):
    folder = tmp_path / "static"
    folder.mkdir()
    for name in ("journal.html", "checkout.html", "checkout.js"):
        (folder / name).write_text("<!doctype html><title>t</title>", encoding="utf-8")
    return folder


@pytest.fixture
def make_client(tmp_path, shop, static_dir):
    def make(**options):
        options = {"team_token": TOKEN, "database_path": str(tmp_path / "pay.db"),
                   "webhook_url": "http://shop/webhooks/payment",
                   "tick": 0.01, "retry_base": 0.01, "retry_max": 0.02} | options
        return TestClient(create_app(Settings(**options), httpx.MockTransport(shop), static_dir))
    return make


@pytest.fixture
def client(make_client):
    with make_client() as client:
        yield client


def wait_for(condition, seconds=5):
    end = time.monotonic() + seconds
    while not condition():
        assert time.monotonic() < end, "condition was not reached in time"
        time.sleep(0.01)

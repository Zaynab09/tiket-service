import sqlite3
import time

from conftest import AUTH, TOKEN, wait_for
from test_api import create, pay


def webhook_state(client):
    return client.get("/journal/api").json()[0]["webhook"]


def test_delivery(client, shop):
    payment = create(client)
    pay(client)
    wait_for(lambda: webhook_state(client) == "delivered")
    assert shop.calls == [(TOKEN, payment | {"status": "succeeded"})]


def test_retry_until_success(client, shop):
    shop.codes = [500, 503, 302]
    create(client)
    pay(client)
    wait_for(lambda: webhook_state(client) == "delivered")
    assert len(shop.calls) == 4


def test_gives_up_after_max_attempts(make_client, shop):
    shop.code = 500
    with make_client(max_attempts=3) as client:
        create(client)
        pay(client)
        wait_for(lambda: webhook_state(client) == "failed")
        time.sleep(0.1)
        assert len(shop.calls) == 3


def test_permanent_refusal(client, shop):
    for number, code in enumerate((401, 404, 422), 1):
        shop.code = code
        create(client, f"o-{number}")
        pay(client, f"o-{number}")
        wait_for(lambda: webhook_state(client) == "failed")
        time.sleep(0.1)
        assert len(shop.calls) == number


def test_resend_after_restart_keeps_the_result(make_client, shop, tmp_path):
    shop.code = 500
    with make_client(retry_base=60, retry_max=60) as client:
        payment = create(client)
        pay(client)
        wait_for(lambda: len(shop.calls) == 1)
        # The refund comes before the success webhook was delivered.
        refund = client.post("/refunds", json={"payment_id": payment["payment_id"]}, headers=AUTH)
        assert refund.status_code == 201
    shop.code, shop.calls = 200, []
    # The retry time is stored too, so the new process waits for it.
    with make_client() as client:
        db = sqlite3.connect(tmp_path / "pay.db")
        with db:
            db.execute("UPDATE payments SET next_attempt = 0")
        db.close()
        wait_for(lambda: webhook_state(client) == "delivered")
    assert [body["status"] for _, body in shop.calls] == ["succeeded"]


def test_expiry(make_client, shop):
    with make_client(ttl=0.05) as client:
        create(client)
        wait_for(lambda: webhook_state(client) == "delivered")
        assert client.get("/checkout/api/o-1").json()["status"] == "failed"
        assert pay(client).status_code == 409
    assert [body["status"] for _, body in shop.calls] == ["failed"]


def test_auto_confirm(make_client, shop):
    with make_client(auto_confirm=0.05) as client:
        create(client)
        wait_for(lambda: webhook_state(client) == "delivered")
    assert [body["status"] for _, body in shop.calls] == ["succeeded"]


def test_loop_survives_an_error(client, shop, monkeypatch):
    from app.storage import Storage
    original, failures = Storage.due_webhooks, []

    def broken(self, *args):
        if not failures:
            failures.append(1)
            raise OSError("disk")
        return original(self, *args)

    monkeypatch.setattr(Storage, "due_webhooks", broken)
    create(client)
    pay(client)
    wait_for(lambda: webhook_state(client) == "delivered")
    assert failures

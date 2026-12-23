import logging
from concurrent.futures import ThreadPoolExecutor

import pytest

from app.main import Settings
from conftest import AUTH, TOKEN

OK, DECLINED = "4242 4242 4242 4242", "4000000000000002"


def create(client, order="o-1", amount=100):
    response = client.post("/payments", json={"order_id": order, "amount": amount}, headers=AUTH)
    assert response.status_code == 201, response.text
    return response.json()


def pay(client, order="o-1", card=OK):
    return client.post(f"/checkout/api/{order}/pay", json={"card": card})


def test_create_and_list(client):
    payment = create(client)
    assert payment["status"] == "processing" and payment["order_id"] == "o-1"
    assert payment["payment_id"].startswith("p-") and len(payment["payment_id"]) == 34
    listed = client.get("/payments", params={"order_id": "o-1"}, headers=AUTH)
    assert listed.status_code == 200 and listed.json() == [payment]
    assert '"amount":100,' in listed.text
    assert create(client, "o-2", 99.5)["amount"] == 99.5


@pytest.mark.parametrize("body", [
    {"order_id": "", "amount": 1}, {"order_id": "x" * 201, "amount": 1},
    {"order_id": "o", "amount": 0}, {"order_id": "o", "amount": -5},
    {"order_id": "o", "amount": "100"}, {"order_id": "o", "amount": True}])
def test_invalid_payment(client, body):
    assert client.post("/payments", json=body, headers=AUTH).status_code == 422


@pytest.mark.parametrize("raw", ['{"order_id":"o","amount":NaN}', '{"order_id":"o","amount":1e999}',
                                 '{"order_id":"\\ud800","amount":1}'])
def test_hostile_json_is_422(client, raw):
    headers = AUTH | {"Content-Type": "application/json"}
    assert client.post("/payments", content=raw, headers=headers).status_code == 422


@pytest.mark.parametrize("headers", [{}, {"X-Team-Token": "wrong"},
                                     {"X-Team-Token": "пароль".encode()}])
def test_token_required(client, headers):
    headers = headers | {"Content-Type": "application/json"}
    for path in ("/payments", "/refunds"):
        assert client.post(path, content="{broken", headers=headers).status_code == 401
    assert client.get("/payments", headers=headers).status_code == 401


def test_empty_token_refuses_to_start(make_client):
    with pytest.raises(RuntimeError), make_client(team_token=""):
        pass


def test_empty_variables_count_as_unset(monkeypatch):
    for name in ("WEBHOOK_URL", "SITE_URL", "AUTO_CONFIRM_SECONDS", "PAYMENT_TTL_SECONDS"):
        monkeypatch.setenv(name, "")
    settings = Settings.from_env()
    assert settings.auto_confirm is None and settings.ttl == 900
    assert settings.webhook_url == Settings.webhook_url


def test_checkout_flow(client):
    missing = client.get("/checkout/api/o-1")
    assert missing.status_code == 404
    assert missing.json()["detail"] and missing.json()["return_url"].endswith("#checkout")
    assert pay(client).status_code == 404
    assert client.post("/checkout/api/o-1/cancel").status_code == 404
    payment = create(client)
    state = client.get("/checkout/api/o-1").json()
    assert state == payment | {"return_url": Settings.site_url}
    assert pay(client).json()["status"] == "succeeded"
    assert pay(client).status_code == 409
    assert client.post("/checkout/api/o-1/cancel").status_code == 409


def test_declined_and_cancel(client):
    create(client)
    assert pay(client, card=DECLINED).json()["status"] == "failed"
    create(client, "o-2")
    assert client.post("/checkout/api/o-2/cancel").json()["status"] == "failed"
    assert pay(client, "o-2").status_code == 409


def test_paid_booking_cannot_be_paid_twice(client):
    first = create(client)
    pay(client)
    create(client)  # a second payment of the same booking
    assert client.get("/checkout/api/o-1").json()["payment_id"] == first["payment_id"]
    assert pay(client).status_code == 409


def test_other_card_is_not_echoed(client, caplog):
    create(client)
    number = "5555555555554444"
    with caplog.at_level(logging.DEBUG):
        for body in ({"card": number}, {"card": number * 3}, {"card": int(number)},
                     {"number": number}, [number]):
            response = client.post("/checkout/api/o-1/pay", json=body)
            assert response.status_code == 422 and number not in response.text
        broken = client.post("/checkout/api/o-1/pay", content='{"card": "' + number,
                             headers={"Content-Type": "application/json"})
        assert broken.status_code == 422 and number not in broken.text
    assert number not in caplog.text
    assert client.get("/checkout/api/o-1").json()["status"] == "processing"


@pytest.mark.parametrize("actions", [("pay", "pay"), ("pay", "cancel")])
def test_race_has_one_winner(client, actions):
    with ThreadPoolExecutor(8) as pool:
        for number in range(10):
            order = f"race-{number}"
            create(client, order)
            call = {"pay": lambda: pay(client, order),
                    "cancel": lambda: client.post(f"/checkout/api/{order}/cancel")}
            futures = [pool.submit(call[action]) for action in actions * 4]
            codes = sorted(f.result().status_code for f in futures)
            assert codes == [200] + [409] * 7


def test_refund(client):
    payment = create(client)
    body = {"payment_id": payment["payment_id"]}
    assert client.post("/refunds", json=body, headers=AUTH).status_code == 409
    pay(client)
    refunded = client.post("/refunds", json=body, headers=AUTH)
    assert refunded.status_code == 201 and refunded.json()["status"] == "refunded"
    assert client.post("/refunds", json=body, headers=AUTH).status_code == 409
    unknown = client.post("/refunds", json={"payment_id": "p-none"}, headers=AUTH)
    assert unknown.status_code == 404


def test_journal(client):
    create(client, "a")
    create(client, "b")
    rows = client.get("/journal/api").json()
    assert [row["order_id"] for row in rows] == ["b", "a"]
    assert set(rows[0]) == {"payment_id", "order_id", "amount", "status", "created_at", "webhook"}
    assert rows[0]["webhook"] == "none"


def test_token_never_reaches_the_browser(client):
    create(client)
    answers = [client.get("/"), client.get("/checkout"), client.get("/journal/api"),
               client.get("/checkout/api/o-1"), pay(client),
               client.post("/checkout/api/o-1/cancel")]
    for answer in answers:
        assert TOKEN not in answer.text and TOKEN not in str(answer.headers)


def test_headers(client):
    for path in ("/", "/checkout"):
        headers = client.get(path).headers
        assert headers["x-frame-options"] == "DENY"
        assert headers["x-content-type-options"] == "nosniff"
        assert headers["referrer-policy"] == "no-referrer"
        assert headers["cache-control"] == "no-cache"
        assert headers["content-security-policy"] == "default-src 'self'"
    static = client.get("/static/checkout.js")
    assert static.status_code == 200 and static.headers["cache-control"] == "no-cache"
    assert static.headers["x-content-type-options"] == "nosniff"
    assert "content-security-policy" not in client.get("/docs").headers
    assert client.get("/health").status_code == 200

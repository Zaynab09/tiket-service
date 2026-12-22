"""Payment scenarios over live HTTP: a real API process, PostgreSQL and a misbehaving provider."""
import asyncio
import socket
import threading
import time
from collections import Counter
from collections.abc import Callable, Iterator
from uuid import uuid4

import httpx
import pytest
from fake_payments import FakePayments, running
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine
from test_booking import client, reset, server, test_env  # noqa: F401  (fixtures)


@pytest.fixture
def fake(test_env: dict[str, str]) -> Iterator[FakePayments]:
    provider = FakePayments(test_env["TEAM_TOKEN"])
    with running(provider) as url:
        test_env["PAYMENT_URL"] = url
        yield provider


@pytest.fixture
def api(fake: FakePayments, client: httpx.Client) -> httpx.Client:
    fake.callback = str(client.base_url).rstrip("/")
    return client


def wait(check: Callable[[], object], seconds: float = 15) -> None:
    deadline = time.monotonic() + seconds
    while not check():
        assert time.monotonic() < deadline, "condition was not reached in time"
        time.sleep(0.05)


def book(api: httpx.Client, seat: int = 1) -> str:
    response = api.post("/bookings", json={"seat_id": seat})
    assert response.status_code == 201
    return response.json()["id"]


def pay(api: httpx.Client, booking: str) -> int:
    return api.post(f"/bookings/{booking}/pay").status_code


def status(api: httpx.Client, booking: str) -> str:
    return api.get("/bookings/" + booking).json()["status"]


def statuses(fake: FakePayments, booking: str) -> list[str]:
    return sorted(p["status"] for p in fake.of(booking))


def hook(api: httpx.Client, env: dict[str, str], **body: object) -> httpx.Response:
    return api.post("/webhooks/payment", json=body, headers={"X-Team-Token": env["TEAM_TOKEN"]})


def sql(env: dict[str, str], query: str) -> list[tuple]:
    async def run() -> list[tuple]:
        engine = create_async_engine(env["DATABASE_URL"])
        try:
            async with engine.begin() as db:
                result = await db.execute(text(query))
                return [tuple(row) for row in result] if result.returns_rows else []
        finally:
            await engine.dispose()
    return asyncio.run(run())


def test_pay_repeats_and_duplicate_webhooks(api, fake, test_env) -> None:
    booking = book(api)
    response = api.post(f"/bookings/{booking}/pay")
    assert response.status_code == 202
    assert response.json() == api.get("/bookings/" + booking).json()

    async def burst() -> list[int]:
        async with httpx.AsyncClient(base_url=api.base_url, trust_env=False, timeout=30) as http:
            calls = await asyncio.gather(*[http.post(f"/bookings/{booking}/pay") for _ in range(50)])
            return [r.status_code for r in calls]

    assert set(asyncio.run(burst())) == {202}
    wait(lambda: fake.payments)
    assert pay(api, booking) == 202
    fake.settle(fake.payments[0], "succeeded", times=5)
    assert fake.hook_statuses == [200] * 5
    assert status(api, booking) == "paid"
    assert api.get("/seats").json()[0]["status"] == "sold"
    assert pay(api, booking) == 409
    # Messages delivered out of order cannot undo the sale.
    for old in ("processing", "failed"):
        assert hook(api, test_env, payment_id="p-1", order_id=booking, amount=100,
                    status=old).status_code == 200
    assert status(api, booking) == "paid"
    assert fake.creates == [booking] and fake.refunds == []


def test_errors_and_token(api, fake, test_env) -> None:
    for missing in ("invalid", str(uuid4())):
        assert pay(api, missing) == 404
        assert hook(api, test_env, payment_id="p-9", order_id=missing, amount=100,
                    status="succeeded").status_code == 404
    booking = book(api)
    body = {"payment_id": "p-9", "order_id": booking, "amount": 100, "status": "succeeded"}
    for headers in ({}, {"X-Team-Token": "wrong"}):
        assert api.post("/webhooks/payment", json=body, headers=headers).status_code == 401
        assert api.post("/webhooks/payment", content=b"{", headers=headers).status_code == 401
    headers = {"X-Team-Token": test_env["TEAM_TOKEN"]}
    for bad in (b"", b"{", b"null", b'{"payment_id":"\\u0000"}', b"\xff"):
        assert api.post("/webhooks/payment", content=bad, headers=headers).status_code == 422
    assert status(api, booking) == "held"


def test_failed_then_second_attempt(api, fake) -> None:
    booking = book(api)
    assert pay(api, booking) == 202
    wait(lambda: fake.payments)
    fake.settle(fake.payments[0], "failed")
    assert status(api, booking) == "held"
    wait(lambda: pay(api, booking) == 202 and len(fake.payments) == 2)
    fake.settle(fake.payments[1], "succeeded")
    assert status(api, booking) == "paid"
    assert statuses(fake, booking) == ["failed", "succeeded"]


def test_late_money_is_refunded_without_touching_new_booking(api, fake, test_env) -> None:
    reset(api, test_env, 2, seconds=1)
    rebooked, free = book(api, 1), book(api, 2)
    assert pay(api, rebooked) == pay(api, free) == 202
    wait(lambda: len(fake.payments) == 2)
    time.sleep(1.1)
    assert pay(api, free) == 409
    reset_hold = sql(test_env, "UPDATE hall_settings SET hold_seconds = 300 RETURNING 1")
    assert reset_hold == [(1,)]
    second = book(api, 1)
    # The first refund answer is lost and the next one is an error: money still returns once.
    fake.on_refund = lambda n: ("drop_after", "500")[n] if n < 2 else "ok"
    for payment in list(fake.payments):
        fake.settle(payment, "succeeded", times=2)
    wait(lambda: status(api, rebooked) == status(api, free) == "refunded")
    assert statuses(fake, rebooked) == statuses(fake, free) == ["refunded"]
    assert status(api, second) == "held"
    assert [s["status"] for s in api.get("/seats").json()] == ["held", "free"]


def test_lost_webhook_is_found_by_reconciliation(api, fake) -> None:
    booking = book(api)
    assert pay(api, booking) == 202
    wait(lambda: fake.payments)
    fake.payments[0]["status"] = "succeeded"
    wait(lambda: status(api, booking) == "paid")


@pytest.mark.parametrize("failure", ["500_after", "drop_after"])
def test_lost_create_response_does_not_charge_twice(api, fake, failure) -> None:
    fake.on_create = lambda n: failure
    booking = book(api)
    assert pay(api, booking) == 202
    wait(lambda: fake.payments)
    for _ in range(20):
        assert pay(api, booking) == 202
        time.sleep(0.2)
    fake.settle(fake.payments[0], "succeeded")
    assert status(api, booking) == "paid"
    assert fake.creates == [booking]


def test_rejected_request_is_repeated_and_empty_attempt_is_released(api, fake) -> None:
    fake.on_create = lambda n: ("400", "500")[n] if n < 2 else "ok"
    fake.outcome = lambda n: "succeeded"
    booking = book(api)
    assert pay(api, booking) == 202
    wait(lambda: len(fake.creates) == 2)  # 400 created nothing, so the worker asked again.
    # After 500 the provider list stays empty; then the buyer may start a new attempt.
    wait(lambda: pay(api, booking) in (202, 409) and status(api, booking) == "paid")
    assert len(fake.creates) == 3 and statuses(fake, booking) == ["succeeded"]


def test_duplicate_and_wrong_amount_are_refunded(api, fake) -> None:
    booking = book(api)
    assert pay(api, booking) == 202
    wait(lambda: fake.payments)
    fake.settle(fake.payments[0], "succeeded")
    fake.settle(fake.add(booking, "processing"), "succeeded", times=2)
    wait(lambda: statuses(fake, booking) == ["refunded", "succeeded"])
    assert status(api, booking) == "paid" and fake.payments[0]["status"] == "succeeded"
    cheap = book(api, 2)
    fake.settle(fake.add(cheap, "processing", amount=1), "succeeded")
    wait(lambda: statuses(fake, cheap) == ["refunded"])
    assert status(api, cheap) == "held"


def test_reset_with_payments(api, fake, test_env) -> None:
    booking = book(api)
    assert pay(api, booking) == 202
    wait(lambda: fake.payments)
    reset(api, test_env, 1)
    fake.settle(fake.payments[0], "succeeded")
    assert fake.hook_statuses == [404]
    assert api.get("/seats").json() == [{"id": 1, "status": "free"}]
    assert pay(api, book(api)) == 202
    wait(lambda: len(fake.payments) == 2)


def test_kill_during_charge_and_refund(fake, test_env) -> None:
    def recover() -> None:  # Do not wait for the 30 second lease of the killed process.
        sql(test_env, "UPDATE payment_jobs SET leased_until = NULL, next_run_at = now()")

    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        url = fake.callback = f"http://127.0.0.1:{listener.getsockname()[1]}"
        fake.create_delay = 2
        with server(test_env, listener), httpx.Client(base_url=url, trust_env=False) as api:
            booking = book(api)
            assert pay(api, booking) == 202
            wait(lambda: fake.payments)  # Charged, but the API is killed before the response.
        assert sql(test_env, "SELECT state FROM payment_attempts") == [("sending",)]
        fake.payments[0]["status"] = "succeeded"
        recover()
        fake.on_refund = lambda n: "500"
        with server(test_env, listener), httpx.Client(base_url=url, trust_env=False) as api:
            wait(lambda: status(api, booking) == "paid")
            fake.settle(fake.add(booking, "processing"), "succeeded")
            wait(lambda: fake.refunds)
        recover()
        fake.on_refund = lambda n: "ok"
        with server(test_env, listener), httpx.Client(base_url=url, trust_env=False) as api:
            wait(lambda: statuses(fake, booking) == ["refunded", "succeeded"])
            assert status(api, booking) == "paid"
    assert fake.creates == [booking]


def test_money_matches_after_chaotic_load(api, fake, test_env) -> None:
    """Rules 1, 4, 5, 7: 500 parallel requests, errors, lost and repeated webhooks, late money."""
    reset(api, test_env, 100, seconds=300)
    late = threading.Event()
    fake.on_create = lambda n: ("ok", "ok", "500_after", "drop_after", "400")[n % 5]
    fake.on_refund = lambda n: ("ok", "500", "drop_after")[n % 3]
    fake.outcome = lambda n: "failed" if n % 7 == 0 else "succeeded"
    fake.webhooks = lambda n: n % 4  # From lost to delivered three times.
    fake.before_result = lambda n: late.wait() if n % 3 == 0 else None
    bookings: list[str] = []

    async def load() -> Counter[int]:
        limits = httpx.Limits(max_connections=500)
        async with httpx.AsyncClient(base_url=api.base_url, limits=limits, trust_env=False,
                                     timeout=30) as http:
            held = await asyncio.gather(*[http.post("/bookings", json={"seat_id": n})
                                          for n in range(1, 101)])
            bookings.extend(r.json()["id"] for r in held)
            calls = await asyncio.gather(*[http.post(f"/bookings/{b}/pay") for b in bookings * 5])
            return Counter(r.status_code for r in calls)

    codes = asyncio.run(load())
    assert sum(codes.values()) == 500 and set(codes) <= {202, 409}, codes
    # Every third result arrives only after its booking has expired.
    wait(lambda: not sql(test_env, "SELECT 1 FROM payment_attempts WHERE state = 'queued'"), seconds=60)
    with fake.lock:
        waiting = [p["order_id"] for p in fake.payments if p["status"] == "processing"]
    sql(test_env, "UPDATE bookings SET expires_at = now() WHERE status = 'held' AND id IN ("
                  + ",".join(f"'{order}'" for order in waiting) + ")")
    late.set()

    def consistent() -> bool:
        for booking in bookings:
            found = statuses(fake, booking)
            if "processing" in found:
                return False
            if found.count("succeeded") != (status(api, booking) == "paid"):
                return False
        return not sql(test_env, "SELECT 1 FROM payments WHERE status = 'processing' "
                                 "OR (refund_required AND status <> 'refunded')")

    wait(consistent, seconds=60)
    final = Counter(status(api, b) for b in bookings)
    print(codes, final, Counter(p["status"] for p in fake.payments), len(fake.refunds))
    assert final["paid"] and final["refunded"]
    assert set(fake.hook_statuses) == {200}
    assert fake.excess_refunds == []  # Money that has already returned is never asked for again.

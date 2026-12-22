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
    fake.on_refund = lambda n: ("drop_after", "500_after")[n] if n < 2 else "ok"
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


@pytest.mark.parametrize("failure", ["400", "500"])
def test_empty_listing_does_not_release_uncertain_attempt(api, fake, test_env, failure) -> None:
    fake.on_create = lambda n: failure
    fake.hide_payments = True
    booking = book(api)
    assert pay(api, booking) == 202
    wait(lambda: len(fake.empty_reads) >= 2)
    assert pay(api, booking) == 202
    assert sql(test_env, "SELECT state FROM payment_attempts") == [("sending",)]
    assert fake.creates == [booking]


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
        fake.on_refund = lambda n: "500_after"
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
    fake.on_refund = lambda n: ("ok", "500_after", "drop_after")[n % 3]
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


def test_lost_response_hidden_past_old_deadline_and_restart(fake, test_env) -> None:
    fake.on_create = lambda n: "drop_after"
    fake.hide_payments = True
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        url = fake.callback = f"http://127.0.0.1:{listener.getsockname()[1]}"
        with server(test_env, listener), httpx.Client(base_url=url, trust_env=False) as api:
            booking = book(api)
            assert pay(api, booking) == 202
            wait(lambda: fake.payments)
            accepted = time.monotonic()
            fake.settle(fake.payments[0], "succeeded", times=0)
            wait(lambda: fake.empty_reads)
        # SIGKILL has terminated the first API process. Only release the job lease.
        sql(test_env, "UPDATE payment_jobs SET leased_until=NULL, next_run_at=now()")
        with server(test_env, listener), httpx.Client(base_url=url, trust_env=False) as api:
            wait(lambda: fake.empty_reads[-1] > accepted + 20, seconds=40)

            async def buyers() -> list[int]:
                async with httpx.AsyncClient(base_url=url, trust_env=False) as http:
                    responses = await asyncio.gather(*[
                        http.post(f"/bookings/{booking}/pay") for _ in range(50)
                    ])
                    return [response.status_code for response in responses]

            assert asyncio.run(buyers()) == [202] * 50
            assert sql(test_env, "SELECT state FROM payment_attempts") == [("sending",)]
            fake.hide_payments = False
            wait(lambda: status(api, booking) == "paid", seconds=30)
            assert pay(api, booking) == 409
    assert fake.creates == [booking] and fake.refunds == []


def test_only_fresh_confirmed_failure_allows_next_charge(api, fake, test_env) -> None:
    fake.on_create = lambda n: "drop_after"
    fake.hide_payments = True
    booking = book(api)
    assert pay(api, booking) == 202
    wait(lambda: fake.payments)
    failed = fake.payments[0]
    fake.settle(failed, "failed")
    assert pay(api, booking) == 202
    wait(lambda: len(fake.payments) == 2)
    fake.settle(failed, "failed", times=3)  # Old failure must not release the newer attempt.
    assert pay(api, booking) == 202
    assert sql(test_env, "SELECT state FROM payment_attempts ORDER BY state") == [("sending",), ("sent",)]
    fake.settle(fake.payments[1], "succeeded")
    assert status(api, booking) == "paid"
    assert fake.creates == [booking, booking]


def test_legacy_timer_failure_does_not_authorize_new_charge(api, fake, test_env) -> None:
    booking = book(api)
    sql(test_env, f"INSERT INTO payment_attempts (id, booking_id, state) "
                  f"VALUES ('{uuid4()}', '{booking}', 'failed')")
    assert pay(api, booking) == 202
    assert sql(test_env, "SELECT state FROM payment_attempts") == [("failed",)]
    assert fake.creates == []


def test_upgrade_preserves_ambiguous_old_attempts(test_env) -> None:
    import subprocess
    import sys

    def migrate(direction: str, target: str) -> None:
        subprocess.run([sys.executable, "-m", "alembic", direction, target],
                       env=test_env, check=True)

    migrate("downgrade", "0003_payments")
    booking_ids = [uuid4() for _ in range(4)]
    states = ["sending", "queued", "failed", "queued"]
    for seat, (booking, state) in enumerate(zip(booking_ids, states), start=1):
        sql(test_env, f"INSERT INTO bookings VALUES ('{booking}', {seat}, 'held', now() + interval '5 min')")
        deadline = "NULL" if seat == 4 else "now() - interval '1 hour'"
        sql(test_env, f"INSERT INTO payment_attempts(id,booking_id,state,abandon_at) "
                      f"VALUES ('{uuid4()}', '{booking}', '{state}', {deadline})")
    migrate("upgrade", "head")
    assert sql(test_env, "SELECT a.state FROM payment_attempts a JOIN bookings b "
                         "ON a.booking_id=b.id ORDER BY b.seat_id") == [
        ("sending",), ("sending",), ("failed",), ("queued",)
    ]


def test_lost_refund_response_empty_then_stale_listing_after_crash(fake, test_env) -> None:
    fake.hide_payments = True
    fake.on_refund = lambda _: "drop_after"
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        url = fake.callback = f"http://127.0.0.1:{listener.getsockname()[1]}"
        with server(test_env, listener), httpx.Client(base_url=url) as api:
            booking = book(api)
            payment = fake.add(booking, "processing")
            sql(test_env, f"UPDATE bookings SET expires_at=now() WHERE id='{booking}'")
            fake.settle(payment, "succeeded")
            wait(lambda: len(fake.refunds) == 1)
            assert statuses(fake, booking) == ["refunded"]
        # Simulate expiry of a crashed worker's lease, even after a day of waiting.
        sql(test_env, "UPDATE payment_jobs SET leased_until=NULL, next_run_at=now(), "
                      "active_at=now()-interval '2 days'")
        sql(test_env, "UPDATE payments SET refund_sent_at=now()-interval '2 days'")
        reads = len(fake.empty_reads)
        with server(test_env, listener), httpx.Client(base_url=url) as api:
            wait(lambda: len(fake.empty_reads) > reads)
            assert status(api, booking) == "expired"
            fake.stale_refunds = True
            fake.hide_payments = False
            sql(test_env, "UPDATE payment_jobs SET next_run_at=now()")
            wait(lambda: fake.stale_reads > 0, seconds=35)
            assert status(api, booking) == "expired"
            fake.stale_refunds = False
            sql(test_env, "UPDATE payment_jobs SET next_run_at=now()")
            wait(lambda: status(api, booking) == "refunded", seconds=35)
        assert fake.refunds == [payment["payment_id"]]
        assert fake.excess_refunds == []


def test_concurrent_refund_claims_share_one_dispatch_right(client, test_env) -> None:
    from sqlalchemy.ext.asyncio import async_sessionmaker
    from uuid import UUID
    from app.payments.service import start_refund

    booking = UUID(book(client))
    sql(test_env, f"INSERT INTO payments(id, booking_id, amount, status, credited, refund_required) "
                  f"VALUES ('p-one', '{booking}', 100, 'succeeded', false, true)")

    async def race() -> list[str | None]:
        engine = create_async_engine(test_env["DATABASE_URL"])
        session_factory = async_sessionmaker(engine, expire_on_commit=False)

        async def claim() -> str | None:
            async with session_factory() as session:
                return await start_refund(session, booking)

        try:
            return await asyncio.gather(*(claim() for _ in range(30)))
        finally:
            await engine.dispose()

    assert Counter(asyncio.run(race())) == {"p-one": 1, None: 29}


@pytest.mark.parametrize("reply", ["500", "202"])
def test_ambiguous_refund_error_waits_for_authenticated_confirmation(api, fake, test_env, reply) -> None:
    booking = book(api)
    sql(test_env, f"UPDATE bookings SET expires_at=now() WHERE id='{booking}'")
    payment = fake.add(booking, "processing")
    fake.on_refund = lambda _: reply
    fake.hide_payments = True
    fake.settle(payment, "succeeded")
    wait(lambda: fake.refunds)
    reads = len(fake.empty_reads)
    wait(lambda: len(fake.empty_reads) > reads)
    assert fake.refunds == [payment["payment_id"]]
    assert status(api, booking) == "expired"
    fake.settle(payment, "refunded", times=2)
    assert status(api, booking) == "refunded"
    assert fake.refunds == [payment["payment_id"]]


def test_refund_retry_only_after_proven_connection_failure(client, test_env, monkeypatch) -> None:
    from uuid import UUID
    from sqlalchemy.ext.asyncio import async_sessionmaker
    from app.payments.client import NotCreated, PaymentClient
    from app.workers import payments as worker

    booking = UUID(book(client))
    sql(test_env, f"INSERT INTO payments(id,booking_id,amount,status,credited,refund_required) "
                  f"VALUES ('p-unsent','{booking}',100,'succeeded',false,true)")

    async def exercise() -> None:
        engine = create_async_engine(test_env["DATABASE_URL"])
        monkeypatch.setattr(worker, "sessions", async_sessionmaker(engine, expire_on_commit=False))
        provider = PaymentClient("http://localhost", test_env["TEAM_TOKEN"])
        delivered = []
        disconnected = True

        async def request(method, path, **kwargs):
            nonlocal disconnected
            if method == "GET":
                return httpx.Response(200, json=[])
            if disconnected:
                disconnected = False
                raise httpx.ConnectError("connection refused before dispatch")
            delivered.append(kwargs["json"])
            return httpx.Response(201)

        monkeypatch.setattr(provider.http, "request", request)
        try:
            with pytest.raises(NotCreated):
                await worker.reconcile(booking, provider)
            await worker.reconcile(booking, provider)
            await worker.reconcile(booking, provider)
            assert delivered == [{"payment_id": "p-unsent"}]
        finally:
            await provider.close()
            await engine.dispose()

    asyncio.run(exercise())
    assert sql(test_env, "SELECT status FROM payments") == [("refunded",)]


@pytest.mark.parametrize("phase", ["connect", "pool"])
def test_unreachable_provider_is_known_as_not_sent(phase) -> None:
    """The connect and pool limits must fire before the total one, which means 'uncertain'."""
    from app.payments.client import NotCreated, PaymentClient

    class Unreachable(httpx.AsyncBaseTransport):
        async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
            await asyncio.sleep(request.extensions["timeout"][phase])
            raise httpx.ConnectTimeout("no route") if phase == "connect" else httpx.PoolTimeout("busy")

    async def exercise() -> None:
        provider = PaymentClient("http://provider.test", "token")
        await provider.http.aclose()
        provider.http = httpx.AsyncClient(base_url="http://provider.test", transport=Unreachable(),
                                          timeout=provider.http.timeout)
        try:
            results = await asyncio.gather(provider.create(uuid4()), provider.refund("p-1"),
                                           return_exceptions=True)
        finally:
            await provider.close()
        assert [type(result) for result in results] == [NotCreated, NotCreated]

    asyncio.run(exercise())

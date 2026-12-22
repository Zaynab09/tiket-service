"""Live HTTP integration tests. All mutations target a disposable PostgreSQL database."""
import asyncio
import os
import secrets
import socket
import subprocess
import sys
import time
from collections import Counter
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from app.core.database import database_url


@pytest.fixture
def test_env() -> Iterator[dict[str, str]]:
    name = "booking_test_" + uuid4().hex
    url = database_url()

    async def execute_admin(sql: str) -> None:
        engine = create_async_engine(url, isolation_level="AUTOCOMMIT")
        try:
            async with engine.connect() as connection:
                await connection.execute(text(sql))
        finally:
            await engine.dispose()

    asyncio.run(execute_admin(f"CREATE DATABASE {name}"))
    env = dict(os.environ, DATABASE_URL=url.set(database=name).render_as_string(hide_password=False),
               TEAM_TOKEN=secrets.token_urlsafe(), HOLD_SECONDS="300")
    try:
        subprocess.run([sys.executable, "-m", "alembic", "upgrade", "head"], env=env, check=True)
        yield env
    finally:
        asyncio.run(execute_admin(f"DROP DATABASE {name}"))


@contextmanager
def server(env: dict[str, str], listener: socket.socket) -> Iterator[None]:
    proc = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "app.main:app", "--fd", str(listener.fileno()),
         "--no-access-log", "--backlog", "1024", "--timeout-keep-alive", "75"],
        env=env, pass_fds=(listener.fileno(),),
    )
    try:
        address = f"http://127.0.0.1:{listener.getsockname()[1]}"
        with httpx.Client(base_url=address, timeout=0.25, trust_env=False) as probe:
            for _ in range(100):
                if proc.poll() is not None:
                    pytest.fail("Uvicorn exited before startup")
                try:
                    if probe.get("/docs").status_code == 200:
                        break
                except httpx.TransportError:
                    pass
                time.sleep(0.05)
            else:
                pytest.fail("Uvicorn startup timed out")
        yield
    finally:
        proc.kill()
        proc.wait(timeout=10)


@pytest.fixture
def client(test_env: dict[str, str]) -> Iterator[httpx.Client]:
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        with server(test_env, listener), httpx.Client(
            base_url=f"http://127.0.0.1:{listener.getsockname()[1]}", trust_env=False,
        ) as api:
            yield api


def reset(client: httpx.Client, env: dict[str, str], seats: int, seconds: int = 300) -> None:
    response = client.post("/test/reset", json={"seats": seats, "hold_seconds": seconds},
                           headers={"X-Team-Token": env["TEAM_TOKEN"]})
    assert response.status_code == 200


def test_initial_hall_and_default_hold(client: httpx.Client) -> None:
    assert client.get("/seats").json() == [{"id": n, "status": "free"} for n in range(1, 101)]
    before = datetime.now(UTC)
    response = client.post("/bookings", json={"seat_id": 15})
    assert response.status_code == 201
    data = response.json()
    assert set(data) == {"id", "seat_id", "status", "expires_at"}
    assert UUID(data["id"]).version == 4
    assert data["expires_at"].endswith("Z")
    assert 299 <= (datetime.fromisoformat(data["expires_at"]) - before).total_seconds() <= 301
    assert data["status"] == "held" and data["seat_id"] == 15
    assert client.get("/bookings/" + data["id"]).json() == data


def test_auth_reset_and_missing_ids(client: httpx.Client, test_env: dict[str, str]) -> None:
    reset(client, test_env, 2)
    held = client.post("/bookings", json={"seat_id": 1}).json()
    for headers in ({}, {"X-Team-Token": "incorrect"}):
        assert client.post("/test/reset", headers=headers,
                           json={"seats": 0, "hold_seconds": 1}).status_code == 401
    assert client.get("/bookings/" + held["id"]).json() == held
    reset(client, test_env, 1)
    for missing in (held["id"], "invalid", str(uuid4())):
        assert client.get("/bookings/" + missing).status_code == 404
    assert client.post("/bookings", json={"seat_id": 2}).status_code == 404
    assert client.post("/bookings", json={"seat_id": 1}).json()["id"] != held["id"]


def test_expiration_and_reuse(client: httpx.Client, test_env: dict[str, str]) -> None:
    reset(client, test_env, 1, seconds=1)
    held = client.post("/bookings", json={"seat_id": 1}).json()
    assert client.get("/seats").json() == [{"id": 1, "status": "held"}]
    assert client.post("/bookings", json={"seat_id": 1}).status_code == 409
    time.sleep(1.05)
    assert client.get("/seats").json() == [{"id": 1, "status": "free"}]
    assert client.get("/bookings/" + held["id"]).json()["status"] == "expired"
    again = client.post("/bookings", json={"seat_id": 1})
    assert again.status_code == 201 and again.json()["id"] != held["id"]
    assert client.get("/bookings/" + held["id"]).json()["status"] == "expired"


def test_500_requests_one_seat(client: httpx.Client, test_env: dict[str, str]) -> None:
    reset(client, test_env, 1)

    async def race() -> Counter[int]:
        limits = httpx.Limits(max_connections=500)
        async with httpx.AsyncClient(base_url=client.base_url, limits=limits,
                                     trust_env=False, timeout=30) as api:
            async with asyncio.timeout(30):
                responses = await asyncio.gather(*[
                    api.post("/bookings", json={"seat_id": 1}) for _ in range(500)
                ])
            return Counter(response.status_code for response in responses)

    assert asyncio.run(race()) == {201: 1, 409: 499}


def test_process_crash_preserves_booking_and_reset_settings(test_env: dict[str, str]) -> None:
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        url = f"http://127.0.0.1:{listener.getsockname()[1]}"
        with server(test_env, listener), httpx.Client(base_url=url) as api:
            reset(api, test_env, 2, seconds=120)
            held = api.post("/bookings", json={"seat_id": 1}).json()
        with server(test_env, listener), httpx.Client(base_url=url) as api:
            assert api.get("/bookings/" + held["id"]).json() == held
            assert api.post("/bookings", json={"seat_id": 1}).status_code == 409
            second = api.post("/bookings", json={"seat_id": 2}).json()
            remaining = datetime.fromisoformat(second["expires_at"]) - datetime.now(UTC)
            assert 117 < remaining.total_seconds() <= 120


def test_reset_racing_reservations(client: httpx.Client, test_env: dict[str, str]) -> None:
    reset(client, test_env, 1)

    async def race() -> None:
        async with httpx.AsyncClient(base_url=client.base_url, trust_env=False) as api:
            writes = [api.post("/bookings", json={"seat_id": 1}) for _ in range(25)]
            resets = [api.post("/test/reset", json={"seats": 1, "hold_seconds": 300},
                               headers={"X-Team-Token": test_env["TEAM_TOKEN"]}) for _ in range(5)]
            results = await asyncio.gather(*writes, *resets)
            assert all(r.status_code in (201, 409) for r in results[:25])
            assert all(r.status_code == 200 for r in results[25:])
            held = [r.json()["id"] for r in results[:25] if r.status_code == 201]
            surviving = [await api.get("/bookings/" + key) for key in held]
            assert all(r.status_code in (200, 404) for r in surviving)
            count = sum(r.status_code == 200 for r in surviving)
            assert count <= 1
            expected = "held" if count else "free"
            assert (await api.get("/seats")).json() == [{"id": 1, "status": expected}]

    asyncio.run(race())


def test_paid_seat_and_database_constraint(client: httpx.Client, test_env: dict[str, str]) -> None:
    from sqlalchemy.exc import IntegrityError

    held = client.post("/bookings", json={"seat_id": 1}).json()

    async def setup_paid() -> None:
        engine = create_async_engine(test_env["DATABASE_URL"])
        try:
            async with engine.begin() as db:
                await db.execute(text("UPDATE bookings SET status='paid' WHERE id=:id"), {"id": held["id"]})
            with pytest.raises(IntegrityError) as error:
                async with engine.begin() as db:
                    await db.execute(text("INSERT INTO bookings(id, seat_id, status, expires_at) "
                                          "VALUES (:id, 1, 'held', now())"), {"id": uuid4()})
            assert error.value.orig.sqlstate == "23505"
        finally:
            await engine.dispose()

    asyncio.run(setup_paid())
    assert client.get("/seats").json()[0] == {"id": 1, "status": "sold"}
    assert client.post("/bookings", json={"seat_id": 1}).status_code == 409

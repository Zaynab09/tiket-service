"""Exercise a disposable Compose stack, including a SIGKILL during Locust traffic."""
import asyncio
import csv
import os
import secrets
import subprocess
import sys
import time
from collections import Counter
from pathlib import Path
from tempfile import mkdtemp
from uuid import uuid4

import httpx

ROOT = Path(__file__).resolve().parents[1]


async def check_single_wave(url: str, certificate: Path) -> None:
    """One synchronized batch on seat 3 in the fresh test hall."""
    limits = httpx.Limits(max_connections=500)
    async with httpx.AsyncClient(base_url=url, verify=str(certificate), trust_env=False,
                                 timeout=30, limits=limits) as client:
        started = time.monotonic()
        async with asyncio.timeout(30):
            responses = await asyncio.gather(*[
                client.post("/bookings", json={"seat_id": 3}) for _ in range(500)
            ])
        counts = Counter(response.status_code for response in responses)
        print(f"500 concurrent HTTPS requests: {dict(counts)}, {time.monotonic() - started:.2f}s")
        assert counts == {201: 1, 409: 499}


def check(work: Path) -> None:
    project = "tiket-check-" + uuid4().hex[:12]
    print(f"Test project: {project}; private configuration: {work}", flush=True)
    envfile = work / ".env"
    token = secrets.token_urlsafe()
    live = work / "live"
    archive = work / "archive"
    webroot = work / "webroot"
    for path in (live, archive, webroot):
        path.mkdir()
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                    "-keyout", str(live / "privkey.pem"), "-out", str(live / "fullchain.pem"),
                    "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost"],
                   check=True, stderr=subprocess.DEVNULL)
    override = work / "test.yml"
    override.write_text(
        "services:\n  nginx:\n    ports: !override\n"
        '      - "127.0.0.1:0:80"\n      - "127.0.0.1:0:443"\n'
        f"    volumes:\n      - {webroot}:/var/www/tiket-acme:ro\n"
    )
    password = secrets.token_urlsafe()
    envfile.write_text(f"POSTGRES_PASSWORD={password}\n"
                       f"DATABASE_URL=postgresql+asyncpg://tickets:{password}@db:5432/tickets\n"
                       f"HOLD_SECONDS=300\nTEAM_TOKEN={token}\nDOMAIN=localhost\n"
                       f"CERT_LIVE_DIR={live}\nCERT_ARCHIVE_DIR={archive}\n")
    env = dict(os.environ, APP_ENV_FILE=str(envfile), API_HOST_PORT="0")
    # Override inherited Compose interpolation with isolated credentials.
    env["POSTGRES_PASSWORD"] = password
    docker = ["sudo", "docker"] if "--sudo-docker" in sys.argv else ["docker"]
    # sudo may discard the caller's environment. Set interpolation values in --env-file too.
    with envfile.open("a") as f:
        f.write(f"APP_ENV_FILE={envfile}\nAPI_HOST_PORT=0\n")
    base = docker + ["compose", "-p", project, "-f", str(ROOT / "docker-compose.yml"),
                     "-f", str(ROOT / "compose.https.yml"), "-f", str(override),
                     "--env-file", str(envfile)]

    def compose(*args: str, capture: bool = False) -> str:
        result = subprocess.run(base + list(args), cwd=ROOT, env=env, check=True,
                                text=True, stdout=subprocess.PIPE if capture else None)
        return (result.stdout or "").strip()

    def wait_ready(url: str) -> None:
        deadline = time.monotonic() + 45
        while time.monotonic() < deadline:
            try:
                if httpx.get(url + "/seats", timeout=2, verify=str(live / "fullchain.pem")).status_code == 200:
                    return
            except httpx.TransportError:
                pass
            time.sleep(0.25)
        raise RuntimeError("API did not become ready")

    def load(url: str, label: str, duration: int) -> subprocess.Popen:
        return subprocess.Popen([str(Path(sys.executable).with_name("locust")),
                                 "-f", str(ROOT / "tests/load/locustfile.py"), "--host", url,
                                 "--headless", "-u", "500", "-r", "500", "-t", f"{duration}s",
                                 "--csv", str(work / label), "--only-summary"], cwd=ROOT,
                                env=dict(os.environ, REQUESTS_CA_BUNDLE=str(live / "fullchain.pem")))

    def stats(label: str) -> dict[str, str]:
        with (work / f"{label}_stats.csv").open() as file:
            return next(row for row in csv.DictReader(file) if row["Name"] == "Aggregated")

    subprocess.run(docker + ["info", "--format", "{{.ServerVersion}}"], check=True)
    with httpx.Client(verify=str(live / "fullchain.pem"), trust_env=False) as client:
        compose("up", "--build", "-d", "--wait")
        tls_port = compose("port", "nginx", "443", capture=True).rsplit(":", 1)[1]
        url = "https://localhost:" + tls_port
        compose("exec", "-T", "nginx", "nginx", "-t")
        wait_ready(url)
        compose("exec", "-T", "db", "pg_isready", "-U", "tickets", "-d", "tickets")
        compose("exec", "-T", "api", "alembic", "current")
        compose("exec", "-T", "api", "alembic", "check")
        compose("exec", "-T", "api", "python", "-c",
                "from urllib.request import urlopen; assert urlopen('http://127.0.0.1:8000/docs').status == 200")
        initial = client.get(url + "/seats").json()
        assert initial == [{"id": n, "status": "free"} for n in range(1, 101)]
        body = {"seats": 100, "hold_seconds": 300}
        assert client.post(url + "/test/reset", json=body).status_code == 401
        assert client.post(url + "/test/reset", json=body, headers={"X-Team-Token": token}).status_code == 200
        with load(url, "healthy", 15) as proc:
            assert proc.wait(timeout=60) == 0
        result = stats("healthy")
        print("Healthy load:", result, flush=True)
        assert int(result["Request Count"]) > 0 and int(result["Failure Count"]) == 0
        assert float(result["Max Response Time"]) <= 30_000

        response = client.post(url + "/bookings", json={"seat_id": 2})
        assert response.status_code == 201
        control = response.json()
        with load(url, "crash", 25) as proc:
            try:
                deadline = time.monotonic() + 15
                while time.monotonic() < deadline:
                    try:
                        if int(stats("crash")["Request Count"]) >= 500:
                            break
                    except (FileNotFoundError, StopIteration):
                        pass
                    time.sleep(0.25)
                else:
                    raise RuntimeError("Load before crash was not confirmed")
                assert proc.poll() is None
                compose("kill", "-s", "SIGKILL", "api")
                compose("up", "-d", "api")
                wait_ready(url)
                assert client.get(url + "/bookings/" + control["id"]).json() == control
                assert client.post(url + "/bookings", json={"seat_id": 2}).status_code == 409
            finally:
                proc.wait(timeout=60)
        assert len(client.get(url + "/seats").json()) == 100
        duplicates = compose("exec", "-T", "db", "psql", "-U", "tickets", "-d", "tickets",
                             "-Atc", "SELECT seat_id FROM bookings WHERE status IN ('held','paid') "
                             "GROUP BY seat_id HAVING count(*) > 1", capture=True)
        assert not duplicates
        print("Crash window:", stats("crash"))
        print("Control booking, seat count and uniqueness verified.")
        asyncio.run(check_single_wave(url, live / "fullchain.pem"))
        compose("ps")


if __name__ == "__main__":
    check(Path(mkdtemp(prefix="tiket-compose-")))

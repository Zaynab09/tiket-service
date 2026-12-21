"""Exercise a disposable Compose stack, including a SIGKILL during Locust traffic."""
import csv
import os
import secrets
import subprocess
import sys
import time
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

import httpx

ROOT = Path(__file__).resolve().parents[1]


def check(work: Path) -> None:
    project = "tiket-check-" + uuid4().hex[:12]
    envfile = work / ".env"
    password = secrets.token_urlsafe()
    envfile.write_text(f"POSTGRES_PASSWORD={password}\n"
                       f"DATABASE_URL=postgresql+asyncpg://tickets:{password}@db:5432/tickets\n"
                       "HOLD_SECONDS=300\n")
    env = dict(os.environ, APP_ENV_FILE=str(envfile), API_HOST_PORT="0")
    # Override inherited Compose interpolation with isolated credentials.
    env["POSTGRES_PASSWORD"] = password
    docker = ["sudo", "-n", "docker"] if "--sudo-docker" in sys.argv else ["docker"]
    # sudo may discard the caller's environment. Set interpolation values in --env-file too.
    with envfile.open("a") as f:
        f.write(f"APP_ENV_FILE={envfile}\nAPI_HOST_PORT=0\n")
    base = docker + ["compose", "-p", project, "-f", str(ROOT / "docker-compose.yml"),
                     "--env-file", str(envfile)]

    def compose(*args: str, capture: bool = False) -> str:
        result = subprocess.run(base + list(args), cwd=ROOT, env=env, check=True,
                                text=True, stdout=subprocess.PIPE if capture else None)
        return (result.stdout or "").strip()

    def wait_ready(url: str) -> None:
        deadline = time.monotonic() + 45
        while time.monotonic() < deadline:
            try:
                if httpx.get(url + "/seats", timeout=2).status_code == 200:
                    return
            except httpx.TransportError:
                pass
            time.sleep(0.25)
        raise RuntimeError("API did not become ready")

    def load(url: str, label: str, duration: int) -> subprocess.Popen:
        return subprocess.Popen([str(Path(sys.executable).with_name("locust")),
                                 "-f", str(ROOT / "tests/load/locustfile.py"), "--host", url,
                                 "--headless", "-u", "500", "-r", "500", "-t", f"{duration}s",
                                 "--csv", str(work / label), "--only-summary"], cwd=ROOT)

    def stats(label: str) -> dict[str, str]:
        with (work / f"{label}_stats.csv").open() as file:
            return next(row for row in csv.DictReader(file) if row["Name"] == "Aggregated")

    subprocess.run(docker + ["info", "--format", "{{.ServerVersion}}"], check=True)
    try:
        compose("up", "--build", "-d", "--wait")
        url = "http://" + compose("port", "api", "8000", capture=True)
        wait_ready(url)
        compose("exec", "-T", "db", "pg_isready", "-U", "tickets", "-d", "tickets")
        compose("exec", "-T", "api", "alembic", "current")
        compose("exec", "-T", "api", "alembic", "check")
        compose("exec", "-T", "api", "python", "-c",
                "from urllib.request import urlopen; assert urlopen('http://127.0.0.1:8000/docs').status == 200")
        initial = httpx.get(url + "/seats").json()
        assert initial == [{"id": n, "status": "free"} for n in range(1, 101)]
        with load(url, "healthy", 15) as proc:
            assert proc.wait(timeout=60) == 0
        result = stats("healthy")
        print("Healthy load:", result, flush=True)
        assert int(result["Request Count"]) > 0 and int(result["Failure Count"]) == 0
        assert float(result["Max Response Time"]) <= 30_000

        response = httpx.post(url + "/bookings", json={"seat_id": 2})
        response.raise_for_status()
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
                assert httpx.get(url + "/bookings/" + control["id"]).json() == control
                assert httpx.post(url + "/bookings", json={"seat_id": 2}).status_code == 409
            finally:
                proc.wait(timeout=60)
        assert len(httpx.get(url + "/seats").json()) == 100
        duplicates = compose("exec", "-T", "db", "psql", "-U", "tickets", "-d", "tickets",
                             "-Atc", "SELECT seat_id FROM bookings WHERE status IN ('held','paid') "
                             "GROUP BY seat_id HAVING count(*) > 1", capture=True)
        assert not duplicates
        print("Crash window:", stats("crash"))
        print("Control booking, seat count and uniqueness verified.")
    finally:
        compose("down", "--volumes", "--remove-orphans")


if __name__ == "__main__":
    with TemporaryDirectory(prefix="tiket-compose-") as directory:
        check(Path(directory))

"""Tiket Pay: a practice payment service. No real money and no real cards."""
import asyncio
import hmac
import logging
import os
from contextlib import asynccontextmanager, suppress
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated

import httpx
from fastapi import FastAPI, HTTPException, Query, Request, Security
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.security import APIKeyHeader
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, StrictFloat, StrictInt, StringConstraints

from app import webhooks
from app.storage import PaymentNotFound, Storage, WrongStatus

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
log = logging.getLogger("pay.api")

STATIC = Path(__file__).parent / "static"
TEST_CARDS = {"4242424242424242": "succeeded", "4000000000000002": "failed"}
SHOP_PATHS = ("/payments", "/refunds")


@dataclass
class Settings:
    team_token: str
    webhook_url: str = "http://tiket-api:8000/webhooks/payment"
    site_url: str = "http://localhost:8080/ui/#checkout"
    database_path: str = "/data/payments.db"
    ttl: float = 900
    auto_confirm: float | None = None
    # Not environment variables: tests make them small.
    tick: float = 0.5
    retry_base: float = 1
    retry_max: float = 30
    max_attempts: int = 20

    @classmethod
    def from_env(cls) -> "Settings":
        def env(name: str, default: str = "") -> str:
            return os.environ.get(name) or default  # an empty variable counts as unset

        auto = env("AUTO_CONFIRM_SECONDS")
        return cls(team_token=env("TEAM_TOKEN"),
                   webhook_url=env("WEBHOOK_URL", cls.webhook_url),
                   site_url=env("SITE_URL", cls.site_url),
                   database_path=env("DATABASE_PATH", cls.database_path),
                   ttl=float(env("PAYMENT_TTL_SECONDS", str(cls.ttl))),
                   auto_confirm=float(auto) if auto else None)


OrderId = Annotated[str, StringConstraints(min_length=1, max_length=200)]
Amount = (Annotated[StrictInt, Field(gt=0, le=10**15)]
          | Annotated[StrictFloat, Field(gt=0, le=1e15, allow_inf_nan=False)])


class NewPayment(BaseModel):
    order_id: OrderId
    amount: Amount


class Refund(BaseModel):
    payment_id: Annotated[str, StringConstraints(min_length=1, max_length=200)]


class Card(BaseModel):
    card: Annotated[str, StringConstraints(max_length=40)]


class Payment(BaseModel):
    payment_id: str
    order_id: str
    amount: int | float
    status: str


# Only describes the header in Swagger. The check itself is in the middleware, because
# FastAPI parses the body first and would answer 422 to a stranger with a broken body.
token_header = Security(APIKeyHeader(name="X-Team-Token", auto_error=False))


def create_app(settings: Settings | None = None,
               transport: httpx.AsyncBaseTransport | None = None,
               static_dir: Path = STATIC) -> FastAPI:
    settings = settings or Settings.from_env()
    storage = Storage(settings.database_path)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        if not settings.team_token.strip():
            raise RuntimeError("TEAM_TOKEN is empty, refusing to start")
        storage.init()
        worker = asyncio.create_task(webhooks.run(storage, settings, transport))
        yield
        worker.cancel()
        with suppress(asyncio.CancelledError):
            await worker

    app = FastAPI(title="Tiket Pay", lifespan=lifespan)

    def token_ok(request: Request) -> bool:
        # Bytes: compare_digest raises on non-ASCII strings. Headers arrive as latin-1.
        sent = request.headers.get("x-team-token", "").encode("latin-1")
        expected = settings.team_token.encode()
        return bool(expected) and hmac.compare_digest(sent, expected)

    @app.middleware("http")
    async def guard(request: Request, call_next):
        path = request.scope["path"]
        shop = path.rstrip("/") in SHOP_PATHS
        if shop and not token_ok(request):
            response = JSONResponse({"detail": "Invalid or missing X-Team-Token"}, 401)
        else:
            response = await call_next(request)
        if shop:
            log.info("%s %r -> %d", request.method, path, response.status_code)
        response.headers["X-Content-Type-Options"] = "nosniff"
        if path.startswith("/static/"):
            response.headers["Cache-Control"] = "no-cache"
        # /docs loads Swagger from a CDN, so the strict policy is not for it.
        elif (response.headers.get("content-type", "").startswith("text/html")
              and not path.startswith(("/docs", "/redoc"))):
            response.headers["X-Frame-Options"] = "DENY"
            response.headers["Referrer-Policy"] = "no-referrer"
            response.headers["Cache-Control"] = "no-cache"
            response.headers["Content-Security-Policy"] = "default-src 'self'"
        return response

    # The default 422 repeats the input, which could be a real card number.
    @app.exception_handler(RequestValidationError)
    async def invalid(request: Request, error: RequestValidationError):
        return JSONResponse({"detail": [{"loc": list(e["loc"]), "msg": e["msg"], "type": e["type"]}
                                        for e in error.errors()]}, 422)

    @app.exception_handler(PaymentNotFound)
    async def not_found(request: Request, error: PaymentNotFound):
        return JSONResponse({"detail": "Платёж не найден", "return_url": settings.site_url}
                            if request.scope["path"].startswith("/checkout/")
                            else {"detail": "Payment not found"}, 404)

    @app.exception_handler(WrongStatus)
    async def conflict(request: Request, error: WrongStatus):
        return JSONResponse({"detail": "Платёж уже завершён"
                             if request.scope["path"].startswith("/checkout/")
                             else "Payment is not succeeded"}, 409)

    # --- Shop API (token) ---

    @app.post("/payments", status_code=201, response_model=Payment,
              dependencies=[token_header])
    def create_payment(body: NewPayment):
        payment = storage.create(body.order_id, body.amount)
        log.info("created %s order=%r amount=%s",
                 payment["payment_id"], body.order_id, body.amount)
        return payment

    @app.get("/payments", response_model=list[Payment], dependencies=[token_header])
    def list_payments(order_id: Annotated[str, Query(min_length=1, max_length=200)]):
        return storage.list_order(order_id)

    @app.post("/refunds", status_code=201, response_model=Payment, dependencies=[token_header])
    def create_refund(body: Refund):
        payment = storage.refund(body.payment_id)
        log.info("refunded %s", payment["payment_id"])
        return payment

    # --- Checkout page API (no token: knowing the booking UUID gives access) ---

    def checkout_view(payment: dict) -> dict:
        return payment | {"return_url": settings.site_url}

    def finish(order_id: str, result: str) -> dict:
        payment = storage.settle(order_id, result)
        log.info("checkout %s -> %s", payment["payment_id"], result)
        return checkout_view(payment)

    @app.get("/checkout/api/{order_id}")
    def checkout_state(order_id: str):
        payment = storage.shown(order_id)
        if payment is None:
            raise PaymentNotFound
        return checkout_view(payment)

    @app.post("/checkout/api/{order_id}/pay")
    def checkout_pay(order_id: str, body: Card):
        # The number is only compared here: never stored, logged or sent back.
        result = TEST_CARDS.get(body.card.replace(" ", ""))
        if result is None:
            raise HTTPException(422, "Принимаются только тестовые карты")
        return finish(order_id, result)

    @app.post("/checkout/api/{order_id}/cancel")
    def checkout_cancel(order_id: str):
        return finish(order_id, "failed")

    @app.get("/journal/api")
    def journal():
        return storage.journal()

    # --- Pages ---

    @app.get("/", include_in_schema=False)
    def journal_page():
        return FileResponse(static_dir / "journal.html")

    @app.get("/checkout", include_in_schema=False)
    def checkout_page():
        return FileResponse(static_dir / "checkout.html")

    @app.get("/health")
    def health():
        return {"status": "ok"}

    app.mount("/static", StaticFiles(directory=static_dir, check_dir=False), name="static")
    return app


app = create_app()

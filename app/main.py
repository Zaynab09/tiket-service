import asyncio
import logging
import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress

from fastapi import FastAPI

from app.bookings.routes import router as booking_router
from app.payments.client import PaymentClient
from app.payments.routes import router as payment_router
from app.seats.routes import router as seat_router
from app.core.database import engine
from app.webhooks.routes import router as webhook_router
from app.workers import payments as payment_worker

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
logging.getLogger("httpx").setLevel(logging.WARNING)


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    url = os.getenv("PAYMENT_URL")
    if url:
        api = PaymentClient(url, os.getenv("TEAM_TOKEN", ""))
        worker = asyncio.create_task(payment_worker.run(api))
    else:
        logging.getLogger("app").warning("PAYMENT_URL is empty: payments are not processed")
    yield
    if url:
        worker.cancel()
        with suppress(asyncio.CancelledError):
            await worker
        await api.close()
    await engine.dispose()


app = FastAPI(title="Ticket Service", lifespan=lifespan)
app.include_router(seat_router)
app.include_router(booking_router)
app.include_router(payment_router)
app.include_router(webhook_router)

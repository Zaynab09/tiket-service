from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI

from app.bookings.routes import router as booking_router
from app.seats.routes import router as seat_router
from app.core.database import engine


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    yield
    await engine.dispose()


app = FastAPI(title="Ticket Service", lifespan=lifespan)
app.include_router(seat_router)
app.include_router(booking_router)

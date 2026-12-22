import asyncio

from alembic import context
from sqlalchemy.engine import Connection

from app.bookings.models import Booking
from app.payments.models import Payment, PaymentAttempt, PaymentJob
from app.seats.models import HallSettings, Seat
from app.core.database import Base, engine


def migrate(connection: Connection) -> None:
    context.configure(connection=connection, target_metadata=Base.metadata)
    with context.begin_transaction():
        context.run_migrations()


async def run() -> None:
    async with engine.connect() as connection:
        await connection.run_sync(migrate)
    await engine.dispose()


asyncio.run(run())

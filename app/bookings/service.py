import os
from datetime import timedelta
from uuid import UUID

from sqlalchemy import RowMapping, case, delete, func, insert, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.bookings.models import Booking
from app.payments.models import Payment, PaymentAttempt, PaymentJob
from app.seats.models import HallSettings, Seat


class SeatNotFound(Exception):
    pass


class SeatUnavailable(Exception):
    pass


def default_hold_seconds() -> int:
    seconds = int(os.getenv("HOLD_SECONDS", "300"))
    if seconds < 1:
        raise ValueError("HOLD_SECONDS must be positive")
    return seconds


async def lock_hall(session: AsyncSession, *, reset: bool = False) -> HallSettings:
    query = select(HallSettings).where(HallSettings.id == 1).with_for_update(read=not reset)
    return (await session.scalars(query)).one()


async def lock_seat(session: AsyncSession, seat_id: int) -> Seat:
    seat = await session.get(Seat, seat_id, with_for_update=True)
    if seat is None:
        raise SeatNotFound
    return seat


async def reserve(session: AsyncSession, seat_id: int) -> Booking:
    if not 1 <= seat_id <= 2147483647:
        raise SeatNotFound
    async with session.begin():
        hall = await lock_hall(session)
        await lock_seat(session, seat_id)
        now = (await session.execute(select(func.clock_timestamp()))).scalar_one()
        current = await session.scalar(select(Booking).where(
            Booking.seat_id == seat_id, Booking.status.in_(("held", "paid"))
        ))
        if current is not None:
            if current.status == "paid" or current.expires_at > now:
                raise SeatUnavailable
            current.status = "expired"
            await session.flush()  # Release the unique index entry before inserting.
        seconds = hall.hold_seconds or default_hold_seconds()
        booking = Booking(seat_id=seat_id, status="held", expires_at=now + timedelta(seconds=seconds))
        session.add(booking)
    return booking


async def read_booking(session: AsyncSession, booking_id: UUID) -> RowMapping | None:
    effective_status = case(
        ((Booking.status == "held") & (Booking.expires_at <= func.statement_timestamp()), "expired"),
        else_=Booking.status,
    )
    query = select(Booking.id, Booking.seat_id, effective_status.label("status"),
                   Booking.expires_at).where(Booking.id == booking_id)
    return (await session.execute(query)).mappings().one_or_none()


async def reset_hall(session: AsyncSession, seats: int, hold_seconds: int) -> None:
    async with session.begin():
        hall = await lock_hall(session, reset=True)
        for model in (PaymentJob, PaymentAttempt, Payment, Booking):  # Children first: foreign keys.
            await session.execute(delete(model))
        await session.execute(delete(Seat))
        await session.execute(insert(Seat).from_select(["id"], select(func.generate_series(1, seats))))
        hall.hold_seconds = hold_seconds

from typing import Annotated, Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy import and_, case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.bookings.models import Booking
from app.core.database import session_dependency
from app.seats.models import Seat

router = APIRouter()


class SeatView(BaseModel):
    id: int
    status: Literal["free", "held", "sold"]


@router.get("/seats")
async def list_seats(session: Annotated[AsyncSession, Depends(session_dependency)]) -> list[SeatView]:
    status = case(
        (Booking.status == "paid", "sold"),
        (Booking.expires_at > func.statement_timestamp(), "held"),
        else_="free",
    )
    query = select(Seat.id, status.label("status")).outerjoin(
        Booking, and_(Booking.seat_id == Seat.id, Booking.status.in_(("held", "paid")))
    ).order_by(Seat.id)
    return [SeatView.model_validate(row) for row in (await session.execute(query)).mappings()]

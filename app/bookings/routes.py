import os
from datetime import datetime
from secrets import compare_digest
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.bookings import service
from app.core.database import session_dependency

router = APIRouter()
Session = Annotated[AsyncSession, Depends(session_dependency)]


class CreateBooking(BaseModel):
    seat_id: int


class BookingView(BaseModel):
    id: UUID
    seat_id: int
    status: Literal["held", "paid", "expired", "refunded"]
    expires_at: datetime


class ResetHall(BaseModel):
    seats: int = Field(ge=0, le=2147483647)
    hold_seconds: int = Field(gt=0, le=2147483647)


@router.post("/bookings", status_code=201, responses={404: {}, 409: {}})
async def create_booking(body: CreateBooking, session: Session) -> BookingView:
    try:
        booking = await service.reserve(session, body.seat_id)
    except service.SeatNotFound:
        raise HTTPException(404, "Seat not found") from None
    except service.SeatUnavailable:
        raise HTTPException(409, "Seat unavailable") from None
    return BookingView.model_validate(booking, from_attributes=True)


@router.get("/bookings/{id}", responses={404: {}})
async def get_booking(id: str, session: Session) -> BookingView:
    try:
        booking_id = UUID(id)
    except ValueError:
        raise HTTPException(404, "Booking not found") from None
    booking = await service.read_booking(session, booking_id)
    if booking is None:
        raise HTTPException(404, "Booking not found")
    return BookingView.model_validate(booking)


def require_team_token(x_team_token: Annotated[str | None, Header()] = None) -> None:
    expected = os.getenv("TEAM_TOKEN")
    if not expected or not x_team_token or not compare_digest(x_team_token.encode(), expected.encode()):
        raise HTTPException(401, "Invalid team token")


@router.post("/test/reset", dependencies=[Depends(require_team_token)], responses={401: {}})
async def reset(body: ResetHall, session: Session) -> dict[str, bool]:
    await service.reset_hall(session, body.seats, body.hold_seconds)
    return {"ok": True}

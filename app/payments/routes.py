from uuid import UUID

from fastapi import APIRouter, HTTPException

from app.bookings.routes import BookingView, Session
from app.payments import service
from app.workers import payments as worker

router = APIRouter()


@router.post("/bookings/{id}/pay", status_code=202, responses={404: {}, 409: {}})
async def pay(id: str, session: Session) -> BookingView:
    try:
        booking = await service.request_payment(session, UUID(id))
    except (ValueError, service.BookingNotFound):
        raise HTTPException(404, "Booking not found") from None
    except service.BookingNotPayable:
        raise HTTPException(409, "Booking cannot be paid") from None
    worker.notify()
    return BookingView.model_validate(booking, from_attributes=True)

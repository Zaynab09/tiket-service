from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, text
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class Booking(Base):
    __tablename__ = "bookings"
    __table_args__ = (
        CheckConstraint("status IN ('held', 'paid', 'expired', 'refunded')"),
        Index("one_live_booking_per_seat", "seat_id", unique=True,
              postgresql_where=text("status IN ('held', 'paid')")),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    seat_id: Mapped[int] = mapped_column(ForeignKey("seats.id"))
    status: Mapped[str]
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))

from datetime import datetime
from decimal import Decimal
from uuid import UUID, uuid4

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, Numeric, text
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class PaymentAttempt(Base):
    """Our intention to charge. Committed before the network call so a crash cannot lose it."""

    __tablename__ = "payment_attempts"
    __table_args__ = (
        CheckConstraint("state IN ('queued', 'sending', 'sent', 'failed', 'cancelled')"),
        Index("one_open_attempt_per_booking", "booking_id", unique=True,
              postgresql_where=text("state IN ('queued', 'sending')")),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    booking_id: Mapped[UUID] = mapped_column(ForeignKey("bookings.id"))
    # sending: the request may have reached the provider and its outcome is not known yet.
    state: Mapped[str]
    # Until this moment an unanswered request may still turn into a charge.
    abandon_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Payment(Base):
    """A payment known to exist at the provider."""

    __tablename__ = "payments"
    __table_args__ = (
        CheckConstraint("status IN ('processing', 'succeeded', 'failed', 'refunded')"),
        CheckConstraint("NOT credited OR (status = 'succeeded' AND NOT refund_required)"),
        Index("one_credited_payment_per_booking", "booking_id", unique=True,
              postgresql_where=text("credited")),
        Index("payments_by_booking", "booking_id"),
    )
    id: Mapped[str] = mapped_column(primary_key=True)
    booking_id: Mapped[UUID] = mapped_column(ForeignKey("bookings.id"))
    amount: Mapped[Decimal] = mapped_column(Numeric)
    status: Mapped[str]
    credited: Mapped[bool] = mapped_column(default=False)
    refund_required: Mapped[bool] = mapped_column(default=False)
    refund_sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class PaymentJob(Base):
    """Schedule of provider calls: at most one worker handles a booking at a time."""

    __tablename__ = "payment_jobs"
    __table_args__ = (Index("payment_jobs_due", "next_run_at"),)
    booking_id: Mapped[UUID] = mapped_column(ForeignKey("bookings.id"), primary_key=True)
    next_run_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    leased_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    active_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))

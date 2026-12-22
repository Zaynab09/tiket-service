"""Financial state changes. Every transaction locks the hall, then the seat, then re-reads the booking.

No function here performs network calls: app.workers.payments does that between transactions.
"""
import logging
from datetime import datetime, timedelta
from uuid import UUID

from sqlalchemy import func, or_, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.bookings.models import Booking
from app.bookings.service import lock_hall, lock_seat
from app.payments.client import PRICE, ProviderPayment
from app.payments.models import Payment, PaymentAttempt, PaymentJob

log = logging.getLogger("app.payments")
# A status only moves forward, so late and repeated messages cannot undo a newer one.
# succeeded outranks failed because it means that money was taken.
RANK = {"processing": 0, "failed": 1, "succeeded": 2, "refunded": 3}
OPEN_ATTEMPT = ("queued", "sending")
LEASE = timedelta(seconds=30)
AUDIT_PERIOD = timedelta(days=1)


class BookingNotFound(Exception):
    pass


class BookingNotPayable(Exception):
    pass


async def lock_booking(session: AsyncSession, booking_id: UUID) -> tuple[Booking, datetime]:
    await lock_hall(session)
    seat_id = await session.scalar(select(Booking.seat_id).where(Booking.id == booking_id))
    if seat_id is None:
        raise BookingNotFound
    await lock_seat(session, seat_id)
    booking = (await session.scalars(select(Booking).where(Booking.id == booking_id)
                                     .execution_options(populate_existing=True))).one()
    now = (await session.execute(select(func.clock_timestamp()))).scalar_one()
    return booking, now


async def open_attempt(session: AsyncSession, booking_id: UUID) -> PaymentAttempt | None:
    return await session.scalar(select(PaymentAttempt).where(
        PaymentAttempt.booking_id == booking_id, PaymentAttempt.state.in_(OPEN_ATTEMPT)))


async def charge_blocked(session: AsyncSession, booking_id: UUID) -> bool:
    # In revision 0003 a local 'failed' attempt could mean only that a timer expired.
    legacy_unknown = select(PaymentAttempt.id).where(
        PaymentAttempt.booking_id == booking_id, PaymentAttempt.state == "failed"
    ).exists()
    existing_charge = select(Payment.id).where(
        Payment.booking_id == booking_id,
        Payment.status != "failed").exists()
    return bool(await session.scalar(select(or_(legacy_unknown, existing_charge))))


async def schedule_now(session: AsyncSession, booking_id: UUID, now: datetime) -> None:
    values = {"next_run_at": now, "active_at": now}
    await session.execute(insert(PaymentJob).values(booking_id=booking_id, **values)
                          .on_conflict_do_update(index_elements=["booking_id"], set_=values))


async def request_payment(session: AsyncSession, booking_id: UUID) -> Booking:
    """Store one intention to pay. A repeated call while it is in progress changes nothing."""
    async with session.begin():
        booking, now = await lock_booking(session, booking_id)
        if booking.status != "held" or booking.expires_at <= now:
            raise BookingNotPayable
        if await open_attempt(session, booking_id) or await charge_blocked(session, booking_id):
            return booking
        session.add(PaymentAttempt(booking_id=booking_id, state="queued"))
        await schedule_now(session, booking_id, now)
    return booking


async def observe(session: AsyncSession, booking: Booking, now: datetime, seen: ProviderPayment) -> None:
    """Apply one fact about a provider payment. Webhooks, responses and reconciliation all end here."""
    created = await session.scalar(insert(Payment).values(
        id=seen.payment_id, booking_id=booking.id, amount=seen.amount, status="processing",
        credited=False, refund_required=False,
    ).on_conflict_do_nothing().returning(Payment.id))
    payment = await session.get(Payment, seen.payment_id, populate_existing=True)
    if payment.booking_id != booking.id:
        log.error("payment %s belongs to booking %s, not %s", payment.id, payment.booking_id, booking.id)
        return
    if created:
        # The answer to our request may be lost, but its payment has shown up.
        await session.execute(update(PaymentAttempt).where(
            PaymentAttempt.booking_id == booking.id, PaymentAttempt.state == "sending",
        ).values(state="sent"))
    if RANK[seen.status] < RANK[payment.status]:
        log.info("payment %s stays %s, ignored %s", payment.id, payment.status, seen.status)
    if not created and RANK[seen.status] <= RANK[payment.status]:
        return
    payment.status = seen.status
    if booking.status == "held" and booking.expires_at <= now:
        booking.status = "expired"
    if payment.status == "succeeded":
        if booking.status == "held" and payment.amount == PRICE:
            booking.status = "paid"
            payment.credited = True
        else:  # Late, duplicate or wrong amount: the money has to go back.
            payment.refund_required = True
    elif payment.status == "refunded":
        if payment.credited or booking.status == "expired":
            booking.status = "refunded"
        payment.credited = False
    await schedule_now(session, booking.id, now)
    log.info("booking %s is %s: payment %s %s credited=%s refund_required=%s", booking.id,
             booking.status, payment.id, payment.status, payment.credited, payment.refund_required)


async def record_payments(session: AsyncSession, booking_id: UUID, seen: list[ProviderPayment]) -> None:
    async with session.begin():
        booking, now = await lock_booking(session, booking_id)
        for item in seen:
            await observe(session, booking, now, item)


async def claim_jobs(session: AsyncSession, limit: int) -> list[UUID]:
    async with session.begin():
        now = func.clock_timestamp()
        due = select(PaymentJob.booking_id).where(
            PaymentJob.next_run_at <= now,
            or_(PaymentJob.leased_until.is_(None), PaymentJob.leased_until <= now),
        ).order_by(PaymentJob.next_run_at).limit(limit).with_for_update(skip_locked=True).cte()
        claimed = await session.scalars(update(PaymentJob).where(PaymentJob.booking_id == due.c.booking_id)
                                        .values(leased_until=now + LEASE)
                                        .returning(PaymentJob.booking_id),
                                        execution_options={"synchronize_session": False})
        return list(claimed)


async def start_attempt(session: AsyncSession, booking_id: UUID) -> UUID | None:
    """Commit 'sending' before the request, so after a crash we check instead of charging again."""
    async with session.begin():
        booking, now = await lock_booking(session, booking_id)
        attempt = await open_attempt(session, booking_id)
        if attempt is None or attempt.state != "queued":
            return None
        if (booking.status != "held" or booking.expires_at <= now
                or await charge_blocked(session, booking_id)):
            attempt.state = "cancelled"
            return None
        attempt.state = "sending"
        return attempt.id


async def cancel_unsent(session: AsyncSession, booking_id: UUID, attempt_id: UUID) -> None:
    """Only a transport error before dispatch can safely release this exact attempt."""
    async with session.begin():
        await lock_booking(session, booking_id)
        await session.execute(update(PaymentAttempt).where(
            PaymentAttempt.id == attempt_id, PaymentAttempt.state == "sending"
        ).values(state="cancelled"))


async def start_refund(session: AsyncSession, booking_id: UUID) -> str | None:
    """Reserve one unsent refund under the seat lock before making the network call."""
    async with session.begin():
        _, now = await lock_booking(session, booking_id)
        payment = await session.scalar(select(Payment).where(
            Payment.booking_id == booking_id, Payment.refund_required,
            Payment.status == "succeeded", Payment.refund_sent_at.is_(None),
        ).order_by(Payment.id).limit(1))
        if payment is None:
            return None
        payment.refund_sent_at = now
        return payment.id


async def release_unsent_refund(session: AsyncSession, booking_id: UUID, payment_id: str) -> None:
    """Only the sender that could not dispatch its POST may release the reservation."""
    async with session.begin():
        await lock_booking(session, booking_id)
        await session.execute(update(Payment).where(
            Payment.booking_id == booking_id, Payment.id == payment_id,
            Payment.status == "succeeded", Payment.refund_required,
        ).values(refund_sent_at=None))


async def record_refund(session: AsyncSession, booking_id: UUID, payment_id: str) -> None:
    async with session.begin():
        booking, now = await lock_booking(session, booking_id)
        await observe(session, booking, now, ProviderPayment(payment_id=payment_id, status="refunded"))


async def finish_job(session: AsyncSession, booking_id: UUID) -> None:
    """Release the lease and choose the next check from the state in the database."""
    async with session.begin():
        _, now = await lock_booking(session, booking_id)
        job = await session.get(PaymentJob, booking_id, with_for_update=True)
        if job is None:
            return
        attempt = await open_attempt(session, booking_id)
        payments = list(await session.scalars(select(Payment).where(Payment.booking_id == booking_id)))
        refunds = [p for p in payments if p.refund_required and p.status == "succeeded"]
        age = now - job.active_at
        fresh_attempt = attempt and attempt.state == "queued"
        if fresh_attempt or any(p.refund_sent_at is None for p in refunds):
            delay = timedelta()
        elif attempt or refunds or any(p.status == "processing" for p in payments):
            delay = min(max(age / 4, timedelta(seconds=2)), timedelta(seconds=30))
        elif age < AUDIT_PERIOD:  # Settled: keep looking for charges that surface late.
            delay = max(age / 2, timedelta(seconds=5))
        else:
            delay = None
        job.next_run_at = None if delay is None else now + delay
        job.leased_until = None

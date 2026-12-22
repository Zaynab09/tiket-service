"""Background exchange with the payment service: charges, refunds, reconciliation, recovery.

All work comes from payment_jobs, so a restarted process continues where the previous one stopped.
"""
import asyncio
import logging
from uuid import UUID

from app.core.database import sessions
from app.payments import service
from app.payments.client import NotCreated, PaymentClient, Uncertain

log = logging.getLogger("app.workers.payments")
CONCURRENCY = 20
POLL_SECONDS = 0.5
# Shorter than the lease: a slow job stops before another worker may take it over.
JOB_TIMEOUT = service.LEASE.total_seconds() - 5
_wake: asyncio.Event | None = None


def notify() -> None:
    if _wake is not None:
        _wake.set()


async def charge(booking_id: UUID, attempt_id: UUID, api: PaymentClient) -> None:
    try:
        payment = await api.create(booking_id)
    except NotCreated:
        async with sessions() as session:
            await service.cancel_unsent(session, booking_id, attempt_id)
    except Uncertain:
        log.warning("charge outcome unknown for booking %s; awaiting reconciliation", booking_id)
    else:
        async with sessions() as session:
            await service.record_payments(session, booking_id, [payment])


async def reconcile(booking_id: UUID, api: PaymentClient) -> None:
    listed = await api.list_payments(booking_id)
    if listed is not None:
        async with sessions() as session:
            await service.record_payments(session, booking_id, listed)
    async with sessions() as session:
        payment_id = await service.start_refund(session, booking_id)
    if payment_id is None:
        return
    try:
        confirmed = await api.refund(payment_id)
    except NotCreated:
        async with sessions() as session:
            await service.release_unsent_refund(session, booking_id, payment_id)
        # Leave the job lease in place to back off after a pre-dispatch failure.
        raise
    if confirmed:
        async with sessions() as session:
            await service.record_refund(session, booking_id, payment_id)


async def process(booking_id: UUID, api: PaymentClient) -> None:
    try:
        async with asyncio.timeout(JOB_TIMEOUT):
            async with sessions() as session:
                attempt_id = await service.start_attempt(session, booking_id)
            if attempt_id is None:
                await reconcile(booking_id, api)
            else:
                await charge(booking_id, attempt_id, api)
            async with sessions() as session:
                await service.finish_job(session, booking_id)
    except service.BookingNotFound:
        log.warning("booking %s was removed by reset during a payment operation", booking_id)
    except Exception:  # The lease expires and the job runs again.
        log.exception("payment job %s failed", booking_id)
    finally:
        notify()


async def run(api: PaymentClient) -> None:
    global _wake
    _wake = asyncio.Event()
    running: set[asyncio.Task[None]] = set()
    try:
        while True:
            _wake.clear()
            claimed: list[UUID] = []
            if len(running) < CONCURRENCY:
                try:
                    async with sessions() as session:
                        claimed = await service.claim_jobs(session, CONCURRENCY - len(running))
                except Exception:
                    log.exception("cannot read payment jobs")
            for booking_id in claimed:
                task = asyncio.create_task(process(booking_id, api))
                running.add(task)
                task.add_done_callback(running.discard)
            try:
                async with asyncio.timeout(POLL_SECONDS):
                    await _wake.wait()
            except TimeoutError:
                pass
    finally:
        _wake = None
        for task in running:
            task.cancel()
        await asyncio.gather(*running, return_exceptions=True)

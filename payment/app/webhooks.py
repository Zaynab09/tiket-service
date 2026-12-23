"""Background loop: expires old payments and delivers webhooks from the database."""
import asyncio
import logging
import time

import httpx

from app.storage import Storage

log = logging.getLogger("pay.webhooks")
TIMEOUT = 10
PARALLEL = 20
# The shop refuses these for good: sending the same body again cannot help.
PERMANENT = {401, 404, 422}


async def deliver(http: httpx.AsyncClient, storage: Storage, settings, hook: dict) -> None:
    attempt = hook.pop("attempts") + 1
    payment_id = hook["payment_id"]
    code = None
    try:
        async with asyncio.timeout(TIMEOUT):  # limits the whole request, not each step of it
            response = await http.post(settings.webhook_url, json=hook,
                                       headers={"X-Team-Token": settings.team_token.encode()})
        code = response.status_code
        answer = str(code)
    except Exception as error:  # any failure must be counted, or the retries never end
        answer = type(error).__name__

    delay = min(settings.retry_base * 2 ** (attempt - 1), settings.retry_max)
    if code is not None and 200 <= code < 300:
        state = "delivered"
    elif code in PERMANENT or attempt >= settings.max_attempts:
        state = "failed"
    else:
        state = "waiting"
    level = logging.ERROR if state == "failed" else logging.INFO
    log.log(level, "webhook %s status=%s attempt %d -> %s: %s",
            payment_id, hook["status"], attempt, answer, state)
    storage.record_attempt(payment_id, state, time.time() + delay)


async def run(storage: Storage, settings, transport: httpx.AsyncBaseTransport | None) -> None:
    # Storage is called without threads on purpose: the queries are tiny, and no delivery
    # can finish between reading the due list and marking it as busy.
    tasks: dict[str, asyncio.Task] = {}

    def done(payment_id: str, task: asyncio.Task) -> None:
        tasks.pop(payment_id, None)
        if not task.cancelled() and task.exception():
            log.error("webhook %s was not recorded", payment_id, exc_info=task.exception())

    async with httpx.AsyncClient(timeout=TIMEOUT, transport=transport, trust_env=False) as http:
        try:
            while True:
                try:
                    expired = storage.settle_older(settings.ttl, "failed")
                    if expired:
                        log.info("expired %d unpaid payment(s)", expired)
                    if settings.auto_confirm is not None:
                        confirmed = storage.settle_older(settings.auto_confirm, "succeeded")
                        if confirmed:
                            log.info("auto confirmed %d payment(s)", confirmed)
                    for hook in storage.due_webhooks(set(tasks), PARALLEL - len(tasks)):
                        payment_id = hook["payment_id"]
                        task = asyncio.create_task(deliver(http, storage, settings, hook))
                        tasks[payment_id] = task
                        task.add_done_callback(lambda t, key=payment_id: done(key, t))
                except Exception:
                    log.exception("background loop failed, will try again")
                await asyncio.sleep(settings.tick)
        finally:
            # An unfinished webhook stays 'waiting' and is sent after the next start.
            for task in list(tasks.values()):
                task.cancel()
            await asyncio.gather(*tasks.values(), return_exceptions=True)

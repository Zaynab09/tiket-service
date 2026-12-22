"""HTTP client of the external payment service. Every request is logged, the token never is."""
import asyncio
import logging
import time
from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID

import httpx
from pydantic import AliasChoices, BaseModel, ConfigDict, Field, TypeAdapter, ValidationError

log = logging.getLogger("app.payments.client")
PRICE = 100
CALL_TIMEOUT = 8
# Pool wait plus connect must end before CALL_TIMEOUT: otherwise a request that was never
# sent looks uncertain, and its charge or refund is never sent again.
CONNECT_TIMEOUT = 3

PaymentId = Annotated[str, Field(min_length=1, max_length=200, pattern=r"^[^\x00-\x1f]+$")]
Amount = Annotated[Decimal, Field(ge=0, max_digits=18, decimal_places=6)]
PaymentStatus = Literal["processing", "succeeded", "failed", "refunded"]


class ProviderPayment(BaseModel):
    # The spec does not fix the name of the identifier in provider responses.
    model_config = ConfigDict(coerce_numbers_to_str=True)
    payment_id: PaymentId = Field(validation_alias=AliasChoices("payment_id", "id"))
    amount: Amount = Decimal(PRICE)
    status: PaymentStatus
    order_id: str | None = None


class NotCreated(Exception):
    """The provider certainly did not accept the payment: sending again is safe."""


class Uncertain(Exception):
    """The money may have been charged: only GET /payments can tell."""

class PaymentClient:
    def __init__(self, url: str, token: str) -> None:
        self.http = httpx.AsyncClient(base_url=url, headers={"X-Team-Token": token},
                                      timeout=httpx.Timeout(CALL_TIMEOUT, connect=CONNECT_TIMEOUT,
                                                            pool=CONNECT_TIMEOUT))

    async def close(self) -> None:
        await self.http.aclose()

    async def _call(self, method: str, path: str, **kwargs) -> httpx.Response:
        details = kwargs.get("json") or kwargs.get("params")
        started = time.monotonic()
        log.info("payment request %s %s %s", method, path, details)
        try:
            async with asyncio.timeout(CALL_TIMEOUT):
                response = await self.http.request(method, path, **kwargs)
        except (httpx.HTTPError, TimeoutError) as error:
            log.warning("payment no response %s %s %s %s in %.2fs", method, path, details,
                        type(error).__name__, time.monotonic() - started)
            raise
        log.info("payment response %s %s %s -> %s %r in %.2fs", method, path, details,
                 response.status_code, response.text[:500], time.monotonic() - started)
        return response

    async def create(self, booking_id: UUID) -> ProviderPayment:
        try:
            response = await self._call("POST", "/payments",
                                        json={"order_id": str(booking_id), "amount": PRICE})
        except (httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout):
            raise NotCreated from None
        except (httpx.HTTPError, TimeoutError):
            raise Uncertain from None
        if response.status_code != 201:
            raise Uncertain
        try:
            payment = ProviderPayment.model_validate_json(response.content)
        except ValidationError:
            raise Uncertain from None
        if payment.order_id not in (None, str(booking_id)):
            raise Uncertain
        return payment

    async def list_payments(self, booking_id: UUID) -> list[ProviderPayment] | None:
        """None means the state is unknown, which is different from an empty list."""
        try:
            response = await self._call("GET", "/payments", params={"order_id": str(booking_id)})
        except (httpx.HTTPError, TimeoutError):
            return None
        if response.status_code != 200:
            return None
        try:
            payments = TypeAdapter(list[ProviderPayment]).validate_json(response.content)
        except ValidationError:
            log.error("payment list for %s has an unexpected format", booking_id)
            return None
        return [p for p in payments if p.order_id in (None, str(booking_id))]

    async def refund(self, payment_id: str) -> bool:
        try:
            response = await self._call("POST", "/refunds", json={"payment_id": payment_id})
        except (httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout):
            raise NotCreated from None
        except (httpx.HTTPError, TimeoutError):
            return False
        return response.status_code == 201

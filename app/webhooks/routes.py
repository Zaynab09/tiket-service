import logging
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from pydantic import BaseModel, ConfigDict, ValidationError

from app.bookings.routes import Session, require_team_token
from app.payments import service
from app.payments.client import Amount, PaymentId, PaymentStatus, ProviderPayment
from app.workers import payments as worker

log = logging.getLogger("app.webhooks")
router = APIRouter()


class PaymentResult(BaseModel):
    model_config = ConfigDict(coerce_numbers_to_str=True)
    payment_id: PaymentId
    order_id: str
    amount: Amount
    status: PaymentStatus


# The body is parsed by hand so that rejected and malformed webhooks are logged as well.
@router.post("/webhooks/payment", responses={401: {}, 404: {}}, openapi_extra={
    "requestBody": {"required": True,
                    "content": {"application/json": {"schema": PaymentResult.model_json_schema()}}},
    "parameters": [{"name": "X-Team-Token", "in": "header", "required": True,
                    "schema": {"type": "string"}}],
})
async def payment_webhook(request: Request, session: Session) -> dict[str, bool]:
    body = await request.body()
    log.info("webhook received %r", body[:1000])
    try:
        require_team_token(request.headers.get("X-Team-Token"))
    except HTTPException:
        log.warning("webhook rejected: invalid token")
        raise
    try:
        result = PaymentResult.model_validate_json(body)
    except ValidationError as error:
        log.warning("webhook rejected: invalid body")
        raise RequestValidationError(error.errors(include_context=False, include_input=False)) from None
    seen = ProviderPayment(payment_id=result.payment_id, amount=result.amount, status=result.status)
    try:
        await service.record_payments(session, UUID(result.order_id), [seen])
    except (ValueError, service.BookingNotFound):
        log.warning("webhook for unknown booking %r, payment %r", result.order_id, result.payment_id)
        raise HTTPException(404, "Booking not found") from None
    worker.notify()
    return {"ok": True}

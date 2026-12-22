"""Retire local deadlines for decisions about external charges."""
from alembic import op
import sqlalchemy as sa

revision = "0004_payment_uncertainty"
down_revision = "0003_payments"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Previously requeued calls (including HTTP 4xx) may have been delivered.
    op.execute("UPDATE payment_attempts SET state='sending' "
               "WHERE state='queued' AND abandon_at IS NOT NULL")
    # Wake audits for bookings previously abandoned on the basis of a timer.
    op.execute("UPDATE payment_jobs SET next_run_at=now(), active_at=now() "
               "WHERE booking_id IN (SELECT booking_id FROM payment_attempts WHERE state='failed')")
    op.drop_column("payment_attempts", "abandon_at")


def downgrade() -> None:
    op.add_column("payment_attempts", sa.Column("abandon_at", sa.DateTime(timezone=True)))

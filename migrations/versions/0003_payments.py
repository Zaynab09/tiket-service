"""Payment attempts, provider payments and the reconciliation schedule."""
from alembic import op
import sqlalchemy as sa

revision = "0003_payments"
down_revision = "0002_hall"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table("payment_attempts",
                    sa.Column("id", sa.Uuid, primary_key=True),
                    sa.Column("booking_id", sa.Uuid, sa.ForeignKey("bookings.id"), nullable=False),
                    sa.Column("state", sa.String, nullable=False),
                    sa.Column("abandon_at", sa.DateTime(timezone=True)),
                    sa.CheckConstraint("state IN ('queued', 'sending', 'sent', 'failed', 'cancelled')"))
    op.create_index("one_open_attempt_per_booking", "payment_attempts", ["booking_id"], unique=True,
                    postgresql_where=sa.text("state IN ('queued', 'sending')"))
    op.create_table("payments",
                    sa.Column("id", sa.String, primary_key=True),
                    sa.Column("booking_id", sa.Uuid, sa.ForeignKey("bookings.id"), nullable=False),
                    sa.Column("amount", sa.Numeric, nullable=False),
                    sa.Column("status", sa.String, nullable=False),
                    sa.Column("credited", sa.Boolean, nullable=False),
                    sa.Column("refund_required", sa.Boolean, nullable=False),
                    sa.Column("refund_sent_at", sa.DateTime(timezone=True)),
                    sa.CheckConstraint("status IN ('processing', 'succeeded', 'failed', 'refunded')"),
                    sa.CheckConstraint("NOT credited OR (status = 'succeeded' AND NOT refund_required)"))
    op.create_index("one_credited_payment_per_booking", "payments", ["booking_id"], unique=True,
                    postgresql_where=sa.text("credited"))
    op.create_index("payments_by_booking", "payments", ["booking_id"])
    op.create_table("payment_jobs",
                    sa.Column("booking_id", sa.Uuid, sa.ForeignKey("bookings.id"), primary_key=True),
                    sa.Column("next_run_at", sa.DateTime(timezone=True)),
                    sa.Column("leased_until", sa.DateTime(timezone=True)),
                    sa.Column("active_at", sa.DateTime(timezone=True), nullable=False))
    op.create_index("payment_jobs_due", "payment_jobs", ["next_run_at"])


def downgrade() -> None:
    op.drop_table("payment_jobs")
    op.drop_table("payments")
    op.drop_table("payment_attempts")

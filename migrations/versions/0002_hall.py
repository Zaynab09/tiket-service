"""Initial hall, booking history and reset settings."""
from alembic import op
import sqlalchemy as sa

revision = "0002_hall"
down_revision = "0001_baseline"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table("seats", sa.Column("id", sa.Integer, primary_key=True, autoincrement=False))
    op.create_table("hall_settings",
                    sa.Column("id", sa.Integer, primary_key=True, autoincrement=False),
                    sa.Column("hold_seconds", sa.Integer),
                    sa.CheckConstraint("id = 1"), sa.CheckConstraint("hold_seconds > 0"))
    op.create_table("bookings",
                    sa.Column("id", sa.Uuid, primary_key=True),
                    sa.Column("seat_id", sa.Integer, sa.ForeignKey("seats.id"), nullable=False),
                    sa.Column("status", sa.String, nullable=False),
                    sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
                    sa.CheckConstraint("status IN ('held', 'paid', 'expired', 'refunded')"))
    op.create_index("one_live_booking_per_seat", "bookings", ["seat_id"], unique=True,
                    postgresql_where=sa.text("status IN ('held', 'paid')"))
    op.execute("INSERT INTO seats SELECT generate_series(1, 100)")
    op.execute("INSERT INTO hall_settings(id) VALUES (1)")


def downgrade() -> None:
    op.drop_table("bookings")
    op.drop_table("hall_settings")
    op.drop_table("seats")

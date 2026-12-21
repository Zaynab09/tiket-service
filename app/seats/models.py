from sqlalchemy import CheckConstraint, Integer
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class Seat(Base):
    __tablename__ = "seats"
    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=False)


class HallSettings(Base):
    __tablename__ = "hall_settings"
    __table_args__ = (CheckConstraint("id = 1"), CheckConstraint("hold_seconds > 0"))
    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=False)
    hold_seconds: Mapped[int | None] = mapped_column(Integer)

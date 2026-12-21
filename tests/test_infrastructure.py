import asyncio

from fastapi.testclient import TestClient
from sqlalchemy import text

from app.core.database import engine, sessions
from app.main import app


def test_swagger_publishes_openapi_schema() -> None:
    with TestClient(app) as client:
        docs = client.get("/docs")
        assert docs.status_code == 200
        assert "/openapi.json" in docs.text
        schema = client.get("/openapi.json")
        assert schema.status_code == 200
        assert schema.json()["info"]["title"] == "Ticket Service"


def test_postgresql_has_baseline_revision() -> None:
    async def check() -> None:
        try:
            async with sessions() as session:
                assert await session.scalar(text("SELECT current_database()"))
                assert await session.scalar(text("SELECT count(*) FROM alembic_version")) >= 1
        finally:
            await engine.dispose()

    asyncio.run(check())

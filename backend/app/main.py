from contextlib import asynccontextmanager

from fastapi import FastAPI
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.config import Settings


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        kwargs = {}
        if settings.database_url.startswith("mysql"):
            kwargs = {"pool_pre_ping": True, "pool_recycle": 3600}
        engine = create_async_engine(settings.database_url, **kwargs)
        app.state.engine = engine
        app.state.sessionmaker = async_sessionmaker(engine, expire_on_commit=False)
        try:
            yield
        finally:
            await engine.dispose()

    app = FastAPI(title="DeepSeek Chat API", lifespan=lifespan)
    app.state.settings = settings

    @app.get("/api/health")
    async def health():
        return {"status": "ok"}

    return app

from contextlib import asynccontextmanager

from fastapi import FastAPI

from app import models  # noqa: F401  (ensure models are registered on Base.metadata)
from app.config import Settings
from app.db import Base, make_engine, make_sessionmaker
from app.routers import conversations as conversations_router
from app.routers import messages as messages_router
from app.routers import session as session_router


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        engine = make_engine(settings.database_url)
        app.state.engine = engine
        app.state.sessionmaker = make_sessionmaker(engine)
        try:
            if settings.database_url.startswith("sqlite"):
                async with engine.begin() as conn:
                    await conn.run_sync(Base.metadata.create_all)
            yield
        finally:
            await engine.dispose()

    app = FastAPI(title="DeepSeek Chat API", lifespan=lifespan)
    app.state.settings = settings

    @app.get("/api/health")
    async def health():
        return {"status": "ok"}

    app.include_router(session_router.router)
    app.include_router(conversations_router.router)
    app.include_router(messages_router.router)

    return app


app = create_app()

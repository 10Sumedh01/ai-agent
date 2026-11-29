import asyncio
import logging
from contextlib import asynccontextmanager

from arq import create_pool
from arq.connections import RedisSettings
from fastapi import Depends, FastAPI
from fastapi.responses import JSONResponse
from qdrant_client import AsyncQdrantClient
from redis.asyncio import Redis
from redis.exceptions import RedisError
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api import agents, auth, conversations, documents
from app.core.config import settings
from app.core.redis import get_redis
from app.db.session import get_db
from app.services.embeddings import get_embedder
from app.services.vectorstore import ensure_collection, get_qdrant

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    embedder = await asyncio.to_thread(get_embedder)  # load model once, off the event loop
    await ensure_collection(get_qdrant(), embedder.dim)
    ingestion_queue = await create_pool(RedisSettings.from_dsn(settings.redis_url))
    app.state.ingestion_queue = ingestion_queue
    try:
        yield
    finally:
        await ingestion_queue.aclose()
        await get_qdrant().close()


app = FastAPI(title="AI Agent Platform", lifespan=lifespan)
app.include_router(auth.router)
app.include_router(conversations.router)
app.include_router(documents.router)
app.include_router(agents.router)

@app.get("/health/live")
async def liveness():
    return {"status": "ok"}


@app.get("/health/ready")
async def readiness(
    db: AsyncSession = Depends(get_db),
    qdrant: AsyncQdrantClient = Depends(get_qdrant),
    redis: Redis = Depends(get_redis),
):
    checks = {"postgresql": "ok", "qdrant": "ok", "redis": "ok"}
    try:
        await db.execute(text("SELECT 1"))
    except SQLAlchemyError:
        logger.exception("Readiness check failed for PostgreSQL")
        checks["postgresql"] = "unavailable"
    try:
        if not await qdrant.collection_exists(settings.qdrant_collection):
            checks["qdrant"] = "unavailable"
    except Exception:
        logger.exception("Readiness check failed for Qdrant")
        checks["qdrant"] = "unavailable"
    try:
        await redis.ping()
    except RedisError:
        logger.exception("Readiness check failed for Redis")
        checks["redis"] = "unavailable"

    ready = all(value == "ok" for value in checks.values())
    return JSONResponse(
        status_code=200 if ready else 503,
        content={"status": "ready" if ready else "not_ready", "dependencies": checks},
    )


@app.get("/health", include_in_schema=False)
async def health():
    return await liveness()
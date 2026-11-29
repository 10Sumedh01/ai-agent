import asyncio
from contextlib import asynccontextmanager

from arq import create_pool
from arq.connections import RedisSettings
from fastapi import FastAPI

from app.api import agents, auth, conversations, documents
from app.core.config import settings
from app.services.embeddings import get_embedder
from app.services.vectorstore import ensure_collection, get_qdrant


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



@app.get("/health")
async def health():
    return {"status": "ok"}
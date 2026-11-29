# Project Architecture and Learning Guide

> Local companion guide. This file is intentionally untracked and should not be
> committed or pushed unless its owner asks.

This guide explains how the AI Agent Platform fits together, where its data
lives, and how to explore the code without reading the whole repository at
once. It describes the merged project with the Groq/Ollama provider settings,
admin controls, LangGraph agent, document worker, and React frontend.

## 1. The project in one picture

The browser talks to a FastAPI API. PostgreSQL stores accounts and chat
history, Redis handles rate limits and document jobs, and Qdrant stores
searchable document vectors. A separate ARQ worker processes uploads. Chat
models generate responses; the embedding model is a separate local component.

```mermaid
flowchart LR
    Browser["React frontend"] -->|HTTP / SSE + JWT| API["FastAPI API"]

    subgraph API_Runtime["API process"]
        Routes["Auth, chat, documents,\nagent, provider, admin routes"]
        Services["Application services"]
        Routes --> Services
    end
    API --> Routes

    Services --> PG[("PostgreSQL")]
    Services --> Redis[("Redis")]
    Services --> Qdrant[("Qdrant vectors")]
    Services --> Uploads["Original files\nbackend/data/documents"]
    Services --> Embedder["Sentence Transformers\nBAAI/bge-small-en-v1.5"]
    Services --> Groq["Groq chat model"]
    Services --> Ollama["Ollama chat model"]
    Services --> Web["Tavily web search\noptional"]

    Redis --> Worker["ARQ ingestion worker"]
    Uploads --> Worker
    Worker --> PG
    Worker --> Embedder
    Worker --> Qdrant

    Agent["LangGraph agent"] --> PG
    Agent --> Services
```

The diagram shows logical connections, not a deployment topology. In local
development the API and worker run as separate Python processes, while Docker
Compose starts PostgreSQL, Redis, and Qdrant.

## 2. Important data stores

| Store | What it contains | What it does not contain |
|---|---|---|
| PostgreSQL | Users, conversations, messages, document metadata, model settings, and LangGraph checkpoints | Uploaded file bytes and vector embeddings |
| Redis | Rate-limit counters and queued ARQ ingestion jobs; Compose enables AOF persistence | Durable chat history |
| Qdrant | Embedded document chunks and metadata used for semantic search | Full conversation records |
| `backend/data/documents` | Original uploaded files, by default | Database records or vectors |

Keep the API and worker pointed at the same PostgreSQL, Redis, Qdrant, and
document-storage path. A document can be marked `ready` only after its content
has been indexed. If the worker cannot read the original file or reach the
stores, ingestion may fail.

### PostgreSQL entity relationship

```mermaid
erDiagram
    USERS ||--o{ CONVERSATIONS : owns
    CONVERSATIONS ||--o{ MESSAGES : contains
    USERS ||--o{ DOCUMENTS : uploads
    USERS ||--o| USER_MODEL_SETTINGS : configures

    USERS {
        uuid id PK
        string email UK
        string hashed_password
        string role
        boolean is_active
        datetime created_at
    }
    CONVERSATIONS {
        uuid id PK
        uuid user_id FK
        string title
        datetime created_at
    }
    MESSAGES {
        uuid id PK
        uuid conversation_id FK
        string role
        text content
        jsonb sources
        datetime created_at
    }
    DOCUMENTS {
        uuid id PK
        uuid user_id FK
        string filename
        string content_type
        integer size_bytes
        string status
        integer chunk_count
        text error
        datetime created_at
    }
    USER_MODEL_SETTINGS {
        uuid user_id PK, FK
        string provider
        string model
        text encrypted_api_key
        datetime updated_at
    }
```

**How to read it**

- `users` own conversations and documents. API queries enforce this ownership;
  clients do not choose another user's ID.
- Deleting a user cascades to their conversations, messages, documents, and
  model settings. Deleting a conversation cascades to its messages.
- `messages.sources` is optional JSONB citation data, such as document name,
  page, chunk, and score.
- `documents` stores metadata and processing state, not the original file or
  its vectors. The usual states are `processing`, `ready`, `failed`, and
  `deleting`.
- `user_model_settings` has one row per user. A user's API key, when saved, is
  encrypted; the API does not return the key itself.
- The LangGraph PostgreSQL checkpointer creates and manages its own checkpoint
  tables in the same PostgreSQL database. They are separate from the
  SQLAlchemy/Alembic entities above and use the conversation UUID as the agent
  thread ID.
- Qdrant points contain each chunk's vector plus `user_id`, `document_id`,
  filename, page, and chunk index. Search always includes a user filter.

Alembic migrations are under `backend/alembic/versions/`. The provider-settings
migration follows the document migration; the admin migration adds `role` and
`is_active` to `users`. Use migrations rather than creating application tables
by hand.

## 3. Main request flows

### Sign-in and protected requests

1. `/auth/register` hashes the password and creates a user.
2. `/auth/login` checks the password and returns a JWT access token.
3. The frontend sends the token in `Authorization: Bearer ...`.
4. `get_current_user` validates the token and loads the active user.
5. Route handlers use that user to scope database rows and document search.

`ADMIN_EMAILS` is a backend environment allowlist. Registering or signing in
with a listed email grants the admin role. Only put email addresses you control
in that setting. Admin endpoints also verify the account's role and active
status.

### Standard chat and RAG

```mermaid
sequenceDiagram
    participant UI as Frontend
    participant API as FastAPI
    participant DB as PostgreSQL
    participant E as Embedder
    participant V as Qdrant
    participant LLM as Groq or Ollama

    UI->>API: POST message (JWT)
    API->>DB: Verify owner; load history and model settings
    API->>DB: Save user message
    opt Document retrieval requested
        API->>E: Embed the question
        E-->>API: Query vector
        API->>V: Search top chunks, filtered by user_id
        V-->>API: Matching passages
    end
    API->>LLM: Prompt + history (+ retrieved context)
    LLM-->>API: Assistant response
    API->>DB: Save response and optional citations
    API-->>UI: JSON response or SSE events
```

The main code path is:

1. `backend/app/api/conversations.py` validates ownership and the request.
2. `backend/app/services/chat.py` stores messages and loads recent history.
3. `backend/app/services/llm.py` selects a chat provider and converts history
   into LangChain messages.
4. If document retrieval was requested, `backend/app/services/rag.py` embeds
   the question and searches Qdrant through `vectorstore.py`.
5. The assistant message and any citations are stored in `messages`.

Regular JSON chat uses `POST /conversations/{id}/messages`. Direct chat can
stream with `POST /conversations/{id}/messages/stream`; the SSE endpoint does
not accept the `use_agent` option.

### Model provider selection

`get_llm` reads the signed-in user's `user_model_settings`. If the user has no
settings row, the configured Groq model is the default. Groq can use an
encrypted per-user key or fall back to the server's `GROQ_API_KEY`. Ollama uses
the configured `OLLAMA_BASE_URL` and a model already installed there.

The provider/model setting controls **chat generation only**. Document
embeddings still use `BAAI/bge-small-en-v1.5` on CPU by default; choosing
Ollama does not switch embeddings to an Ollama embedding model. This also means
the backend process loads/downloads the embedding model on first start.

### Agent tools and state

There are two related agent paths in the API:

- The regular message route can opt into a bounded tool loop with `use_agent`.
  `use_documents` controls document-search availability on that path.
- The dedicated LangGraph agent route streams tool activity and answer tokens
  at `POST /conversations/{id}/agent/stream`. Its trace is available from
  `GET /conversations/{id}/agent/trace`.

The LangGraph agent uses the conversation UUID as its checkpoint thread ID.
Its checkpoint stores agent state, including tool calls/results, while the
`messages` table stores user-visible messages and final citations. Tool
definitions are in `backend/app/agents/`; optional web search needs
`TAVILY_API_KEY`. `GET /agents/tools` reports tool availability. Keep these
routes distinct when tracing behavior; they are not the same handler.

### Document upload and ingestion

```mermaid
sequenceDiagram
    participant UI as Frontend
    participant API as FastAPI
    participant FS as Upload storage
    participant DB as PostgreSQL
    participant R as Redis / ARQ
    participant W as Ingestion worker
    participant E as Embedder
    participant Q as Qdrant

    UI->>API: POST /documents with file
    API->>FS: Store original upload
    API->>DB: Create processing document row
    API->>R: Enqueue document ID
    API-->>UI: 202 Accepted + document ID
    R->>W: Run ingestion job
    W->>FS: Read original file
    W->>W: Extract text and split into chunks
    W->>E: Embed chunks
    E-->>W: Vectors
    W->>Q: Upsert chunks and user/document metadata
    W->>DB: Set ready or failed status and chunk count
    UI->>API: Poll document status
```

The implementation is split across:

- `backend/app/api/documents.py`: upload, status, retry, and delete endpoints.
- `backend/app/services/storage.py`: original files on local persistent storage.
- `backend/app/services/ingest.py`: text extraction, chunking, queue jobs, and
  recovery/retry behavior.
- `backend/app/worker.py`: ARQ process startup and job registration.
- `backend/app/services/embeddings.py`: local CPU sentence-transformer model.
- `backend/app/services/vectorstore.py`: Qdrant collection, indexing, search,
  and deletion.

PDFs use embedded text only; scanned/image-only PDFs need OCR, which is not
implemented. If the worker is stopped, uploaded documents may remain in
`processing` until a worker starts and re-enqueues pending rows.

## 4. Where to look in the repository

| Concern | Start here |
|---|---|
| Application lifecycle, routers, health and metrics | `backend/app/main.py` |
| Environment variables and validation | `backend/app/core/config.py`, `backend/.env.example` |
| Authentication and admin bootstrap | `backend/app/api/auth.py`, `backend/app/api/deps.py` |
| SQLAlchemy entities | `backend/app/db/models.py` |
| Database connection/session | `backend/app/db/session.py` |
| Chat routes, history, RAG and SSE | `backend/app/api/conversations.py`, `backend/app/services/chat.py` |
| Chat provider selection | `backend/app/services/llm.py`, `backend/app/services/model_providers.py` |
| Per-user provider settings | `backend/app/api/model_settings.py`, `backend/app/schemas/model_settings.py` |
| LangGraph agent and checkpoint | `backend/app/api/agent.py`, `backend/app/agents/`, `backend/app/agents/checkpoint.py` |
| Other agent tools/availability | `backend/app/agents/tools.py`, `backend/app/api/agents.py` |
| Document lifecycle | `backend/app/api/documents.py`, `backend/app/services/ingest.py`, `backend/app/worker.py` |
| Embeddings, RAG, vectors | `backend/app/services/embeddings.py`, `rag.py`, `vectorstore.py` |
| Admin API | `backend/app/api/admin.py`, `backend/app/schemas/admin.py` |
| Database schema changes | `backend/alembic/versions/` |
| Local infrastructure | `docker-compose.yml` |
| Frontend | `frontend/src/` |
| Backend tests and dependency overrides | `backend/tests/` |

## 5. A beginner-friendly learning path

Read and run one feature at a time:

1. **Start the infrastructure.** Read `docker-compose.yml`; identify each
   service, port, and named volume.
2. **Understand configuration.** Read `backend/app/core/config.py` and
   `backend/.env.example`. Trace each setting to the function that consumes it.
3. **Learn the database.** Read `backend/app/db/models.py`, then follow the
   Alembic revisions in order. Compare a model field with the migration that
   creates or changes it.
4. **Trace authentication.** Follow `/auth/register` and `/auth/login` through
   the password helpers, database session, JWT creation, and
   `get_current_user`.
5. **Trace a plain chat turn.** Start at the message route, then follow history
   loading, model selection, persistence, and the response schema.
6. **Compare JSON and SSE.** Read both message endpoints and their tests. Notice
   that a streamed response is a sequence of events, not one JSON body.
7. **Trace RAG.** Follow upload -> job queue -> worker -> extraction/chunking ->
   embedding -> Qdrant -> retrieval -> citations.
8. **Compare the two agent paths.** Inspect the regular chat `use_agent` path,
   then the dedicated LangGraph route, graph, tools, checkpoint dependency, and
   trace endpoint.
9. **Explore provider and admin settings.** Trace model settings from the UI
   and API to the user-specific database row; then trace `ADMIN_EMAILS` and the
   admin authorization dependency.
10. **Read tests before changing behavior.** Start with `backend/tests/conftest.py`
    to understand test database setup and dependency fakes, then find the test
    closest to the route you are changing.

For each step, ask: **Which layer validates input? Which dependency identifies
the user? Where is state saved? What happens on failure? How is that behavior
tested?** Those questions reveal the design better than reading files in
alphabetical order.

### Small learning exercises

- Add a test for a new validation rule before implementing it.
- Add pagination metadata or a new conversation filter.
- Add a new safe tool and test the tool's input limits and user scoping.
- Add a document status display or retry action in the frontend.
- Add one new field through a SQLAlchemy model, Alembic migration, schema,
  route, and focused test.
- Add structured error handling while ensuring secrets, prompts, and uploaded
  content do not appear in logs.

## 6. Run and debug the system

Use the quick-start commands in `README.md`. These details help diagnose a
local run:

- **API health:** `GET /health/live` checks that the API process responds.
  `GET /health/ready` checks PostgreSQL, Redis, and Qdrant.
- **Document worker:** run `arq app.worker.WorkerSettings` in a second
  `backend/` terminal. Check the worker output and document status if uploads
  are stuck.
- **Ollama:** it runs where `OLLAMA_BASE_URL` points. A backend inside Docker
  cannot use its own `localhost` to reach Ollama on the host.
- **First run:** loading the embedding model can take time and may download
  model files. The embedder is CPU-based and independent of the selected chat
  provider.
- **Frontend CORS:** configure the exact browser origin in
  `CORS_ALLOWED_ORIGINS`, then restart the API.
- **Database changes:** run `alembic upgrade head` from `backend/` after
  pulling migrations.
- **Persistence:** `docker compose down` preserves named volumes;
  `docker compose down -v` removes the database, Redis, and Qdrant volumes.
  Uploaded originals are in `backend/data/documents` by default.

Do not commit `backend/.env`, API keys, JWT signing secrets, or the provider
credential-encryption key.

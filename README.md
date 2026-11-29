# AI Agent Platform

An AI chat application with a FastAPI backend and a React frontend. It supports
Groq or Ollama chat models, conversations, document search (RAG), tool-using
agents, and administrator controls.

## What it can do

- Register and sign in; keep private conversation history.
- Chat with a Groq cloud model or an Ollama model available to the backend.
- Upload PDF, TXT, and Markdown files and ask questions about their contents.
- Run agent tools for calculations, document search, and optional web search.
- Manage users and account access from the administrator interface.
- Stream chat responses and inspect the dedicated LangGraph agent trace.

Document embeddings are generated separately from chat responses: the backend
uses the local CPU embedding model `BAAI/bge-small-en-v1.5`, then stores vectors
in Qdrant. The API and document worker are separate processes.

## Run it locally

### Requirements

- Python 3.11 or newer
- Docker with Docker Compose
- Node.js 18 or newer (for the frontend)
- A Groq API key, or Ollama installed and reachable by the backend

### 1. Get the code and start the data services

```bash
git clone https://github.com/shubhamyx/ai-agent.git
cd ai-agent
docker compose up -d
```

Docker Compose starts PostgreSQL, Redis, and Qdrant. It does not start the API
or the document worker.

### 2. Install the backend and configure it

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
```

Edit `backend/.env` and set at least a strong `JWT_SECRET` and a model provider:

```dotenv
JWT_SECRET=replace-with-a-random-secret-at-least-32-characters-long
GROQ_API_KEY=your-groq-api-key
```

Generate a JWT secret with:

```bash
python -c 'import secrets; print(secrets.token_urlsafe(32))'
```

For Ollama, install/start Ollama on a host the backend can reach, download a
model (for example `ollama pull llama3.1:8b`), and set `OLLAMA_BASE_URL` if it
is not `http://localhost:11434`. Sign in to the app and select the installed
model in provider settings. If the API runs in a container, `localhost` means
the container, not the host running Ollama.

Optional settings:

- `PROVIDER_CREDENTIALS_ENCRYPTION_KEY`: required to save a user's own Groq
  key. Generate it with
  `python -c 'from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())'`.
  Keep this key stable; changing it prevents decrypting saved keys.
- `ADMIN_EMAILS`: JSON list of trusted email addresses to grant administrator
  access when those users register or sign in, e.g.
  `["admin@example.com"]`. Do not add an address you do not control.
- `TAVILY_API_KEY`: enables the optional web-search tool.

### 3. Create/update the database and run the API

From `backend/` with the virtual environment active:

```bash
alembic upgrade head
uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

Open the API reference at <http://localhost:8000/docs>.

### 4. Start the document worker

In another terminal, activate the same virtual environment and run:

```bash
cd backend
source .venv/bin/activate
arq app.worker.WorkerSettings
```

Keep the worker running to process new document uploads. The worker and API
must use the same database, Redis, Qdrant, and document storage path.

### 5. Start the frontend (optional)

In `backend/.env`, allow the local Vite origin, then restart the API:

```dotenv
CORS_ALLOWED_ORIGINS='["http://localhost:5173"]'
```

In another terminal from the repository root:

```bash
cd frontend
npm install
npm run dev
```

Open <http://localhost:5173>. The frontend uses the API at
`http://localhost:8000` by default.

## First use

1. Register from the frontend.
2. To create an administrator, put the trusted email in `ADMIN_EMAILS`, restart
   the API, and register or sign in with that email.
3. Configure/select Groq or Ollama in provider settings.
4. Create a conversation and send a message. Upload a document and wait for its
   status to become `ready` before asking document questions.

## Data and troubleshooting

- PostgreSQL, Redis, and Qdrant use Docker volumes. `docker compose down` stops
  the services but preserves their data. `docker compose down -v` deletes those
  volumes and their data.
- Original uploads are stored under `backend/data/documents` by default. Keep
  this directory persistent and shared between the API and worker.
- If an upload stays `processing`, check that the ARQ worker is running and can
  connect to Redis and the database.
- If Ollama is unavailable or a model cannot be selected, check that Ollama is
  running at `OLLAMA_BASE_URL` and that the model appears in `ollama list`.
- If the browser cannot call the API, set the exact frontend origin in
  `CORS_ALLOWED_ORIGINS` and restart the API.
- PDF ingestion extracts embedded text only; scanned/image-only PDFs need OCR,
  which is not included.

## Checks

The backend tests use a separate `agent_test` database. Create it once before
the first test run:

```bash
docker compose exec -T postgres psql -U agent -d postgres \
  -c "CREATE DATABASE agent_test;"
```

```bash
# Backend, from backend/ with the virtual environment active
pytest -q

# Frontend, from frontend/
npm test
npm run build
```

See [FRONTEND_DEVELOPMENT.md](FRONTEND_DEVELOPMENT.md) for detailed frontend
API contracts.

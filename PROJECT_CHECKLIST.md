# Project Enhancement Checklist

This checklist is based on the code reviewed on 2026-11-29. It focuses on
backend and project-readiness work; frontend work is intentionally excluded.
Check items off as they are implemented and update this file if priorities or
design choices change.

## Priority 1 — Connect agent tools to chat

- [x] Add an agent orchestration service that builds and runs the tools in
  `backend/app/agents/tools.py`.
- [x] Decide whether tool use is automatic or selected through an explicit
  request option; document the behavior in the chat schema.
- [x] Enforce `agent_max_steps` and add a timeout or other execution budget.
- [x] Preserve the existing normal chat and streaming behavior when tools are
  disabled or not needed.
- [x] Return and persist citations from document and web-search tool results.
- [x] Reject agent mode on the streaming endpoint until an agent streaming loop
  is implemented.
- [x] Handle missing `TAVILY_API_KEY` clearly: keep web search unavailable and
  report which tools are enabled.
- [x] Add focused tests for tool invocation, the tool-call limit, API opt-in,
  citation responses, and the streaming-mode boundary.
- [x] Add tests for calculator limits, document-search tenant isolation,
  optional web search, and tool/LLM failures.

**Suggested approach:** keep the existing direct RAG path as a simple mode and
introduce agent execution behind an explicit option first. Reuse the current
`CitationRegistry`, `build_tools()`, and per-user Qdrant filtering. Only make
tool use the default after behavior and tests are stable.

## Priority 2 — Make document ingestion recoverable

- [ ] Choose durable storage for original uploads (for example, a configured
  local persistent volume for development and object storage for deployment).
- [ ] Replace or supplement in-process FastAPI background tasks with a durable
  job queue and worker for deployments where jobs must survive restarts.
- [ ] Add an owner-only retry endpoint for failed ingestion, or an equivalent
  documented retry workflow.
- [ ] Make ingestion idempotent so retries do not leave duplicate chunks.
- [ ] Ensure deletion consistently cleans up vector points, original files,
  database metadata, and pending jobs.
- [ ] Define how stale `processing` records are detected and recovered.
- [ ] Add tests for worker errors, retry, duplicate processing, deletion during
  processing, and process/job interruption.

**Why:** the current upload flow passes file bytes to an in-process background
task. A process restart can interrupt ingestion, and the current code no longer
retains the original upload or exposes the earlier document retry endpoint.

## Priority 3 — Update project documentation

- [ ] Update `README.md` to describe document upload, background ingestion,
  optional document retrieval, citations, and agent-tool availability accurately.
- [ ] Correct the setup instructions and API examples for current environment
  variables and endpoints.
- [ ] Update `CHANGELOG.md`: it currently describes local file storage and a
  retry endpoint that are not present in the current document API.
- [ ] Add a short explanation of current limitations, including unsupported
  scanned-PDF OCR and the fact that the project is an API rather than a UI.

**Suggested approach:** document implemented behavior separately from planned
work. Include one end-to-end example: upload a document, check its processing
status, then send a chat request with document retrieval enabled.

## Priority 4 — Make dependency setup unambiguous

- [ ] Decide whether the root `requirements.txt` or
  `backend/requirements.txt` is authoritative.
- [ ] Remove duplication or document how the files are generated and kept in
  sync.
- [ ] Verify a clean environment can install dependencies and run the test suite
  using the documented command.

**Why:** two dependency manifests can drift and make onboarding or deployments
install different package sets.

## Priority 5 — Improve operational readiness

- [ ] Separate liveness from readiness; readiness should verify required
  dependencies such as PostgreSQL and Qdrant.
- [ ] Add pagination and limits to conversation and document listing endpoints.
- [ ] Document rate-limit behavior when Redis is unavailable and decide whether
  fail-open behavior is appropriate for the deployment.
- [ ] Add structured request logging and non-sensitive operational metrics for
  ingestion duration, failures, retries, and LLM calls.
- [ ] Configure production-safe secrets, CORS, and API error responses before
  exposing the service publicly.

## Completion notes

- Frontend implementation is outside this checklist's scope.
- Current behavior checked during review: FastAPI chat and SSE endpoints,
  authentication, PostgreSQL persistence, Qdrant document retrieval with
  per-user filters, inline citations, background document ingestion, and
  standalone (not yet chat-integrated) agent tool definitions.

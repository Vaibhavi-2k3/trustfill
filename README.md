# TrustFill — Security Questionnaire & RFP Responder

TrustFill helps startups and small businesses **complete customer security questionnaires and RFPs in minutes instead of days**—using your own company documents, flagging outdated or conflicting answers automatically, and pausing for human approval before exporting a polished, source-backed Excel file.

> Built with **TypeScript, React, Express, `@langchain/langgraph`, Hybrid RAG, SQLite/PostgreSQL, Docker, and GitHub Actions CI.**

---

## Why It Exists

When a growing business sells to larger customers, deals often stall on 100–200 row Excel security questionnaires (*"Do you encrypt data?"*, *"How fast do you report a breach?"*, *"Do you train AI on customer files?"*). Answering them by hand is slow and risky—it is easy to copy an outdated answer from last year's spreadsheet.

TrustFill solves this end-to-end:
1. **Upload your company documents** (security policies, architecture overviews, privacy/DPA docs, public FAQs, and past answered spreadsheets).
2. **Upload the customer's questionnaire** (Excel, CSV, TSV, PDF, Word `.docx`, or text—TrustFill automatically finds every question).
3. **Every question is checked and drafted automatically**—catching policy updates, conflicting numbers, and missing details instead of guessing.
4. **Review, edit, and approve** flagged items in a simple side-by-side drawer with source citations.
5. **Download the finished Excel workbook** (color-coded with answers, match scores, source citations, conflict notes, reviewer comments, and an **Audit Summary** tab).

---

## Key Features

### User-Friendly Website & Authentication
- **Email & Password Sign Up / Sign In / Sign Out** with `scrypt` password hashing and JWT sessions.
- **Enforced Password Policy** (checked live in the UI and validated on the server):
  - At least **6 characters**
  - At least one **uppercase letter** (`A–Z`)
  - At least one **number** (`0–9`)
  - At least one symbol: **`@`** or **`_`**
- **Protected Workspace APIs** (`401` without a valid token) and role-based permissions (`admin`, `security_lead`, `sales_engineer`, `viewer`).
- **Simple, plain-English UI** designed so non-technical founders and small business owners can use it immediately.
- **Keyboard-friendly Review Drawer** (`←` / `→` or `J` / `K` to move between questions, `Esc` to close, one-click copy).

### Intelligent Document Search & Workflow
- **Hybrid RAG Indexing** ([`server/rag.ts`](server/rag.ts), [`server/docParser.ts`](server/docParser.ts)): Section- and page-aware chunking for **PDF (`.pdf`), Word (`.docx`), Excel (`.xlsx`/`.xls`), CSV/TSV, Markdown (`.md`), plain text (`.txt`), HTML (`.html`/`.htm`), JSON, RTF, and XML** files—combining **BM25 keyword search + TF-IDF cosine vector similarity** with security-domain synonym expansion and policy version metadata (`version`, `effective_date`, `supersedes`, `source_policy`). Also extracts questions directly from uploaded PDF, Word, text, CSV, TSV, or Excel questionnaires!
- **Stateful LangGraph Pipeline** ([`server/graph.ts`](server/graph.ts)):
  1. `parse_questions` — Normalizes and splits compound multi-part questions
  2. `retrieve_evidence` — Hybrid RAG retrieval across active docs and past RFPs
  3. `rewrite_and_retrieve` — Conditional retry loop for weak matches
  4. `check_policy_freshness` — Detects superseded policy versions, contradictions (e.g., `SOC 2 Type I → Type II`, `90 → 30 day logs`, `72 → 48 hour breach SLA`, `14 → 30 day subprocessor notice`), and missing/custom-review topics
  5. `draft_answer` — Generates concise, citation-backed responses (works **100% offline** out of the box; optional **Google Gemini**, **OpenAI**, or local **Ollama**)
  6. `flag_review_status` — Routes every row to `Ready to Send`, `Needs Check`, `Old Version`, `Policy Changed`, or `Info Missing`
  7. `human_signoff` — Pauses using **LangGraph `interrupt()`** (`MemorySaver`) until a reviewer approves, edits, or flags answers, then resumes via `Command({ resume })`
- **Compounding Knowledge**: Optionally saves approved Q&A back into your document library so the next questionnaire is even faster.

### Production-Grade Backend Engineering
- **Normalized Relational SQL Database** ([`server/db.ts`](server/db.ts)): 8 tables (`users`, `runs`, `run_rows`, `kb_documents`, `job_queue`, `audit_events`, `webhook_subscriptions`, `webhook_deliveries`) with foreign keys, composite indexes, WAL mode, and ACID `BEGIN IMMEDIATE` transactions. Production **PostgreSQL 16 schema** included in [`db/postgres_schema.sql`](db/postgres_schema.sql).
- **Durable Async Job Queue & DLQ** ([`server/queue.ts`](server/queue.ts)): Background worker with exponential backoff retries, Dead-Letter Queue (DLQ) capture, and one-click retry (`POST /api/runs/sample?async=true`).
- **Redis-Compatible TTL + O(1) LRU Cache** ([`server/cache.ts`](server/cache.ts)): Caches RAG search queries with automatic prefix invalidation on document changes and live hit-rate tracking.
- **HMAC-SHA256 Signed Outbound Webhooks**: Sends `x-trustfill-signature` signed notifications to Slack/CRM subscribers when questionnaires await review or finish.
- **Observability** ([`server/logger.ts`](server/logger.ts), [`server/metrics.ts`](server/metrics.ts)): Structured JSON logs with `x-request-id` correlation IDs, `/health`, `/ready`, and Prometheus `/metrics` (HTTP latency p50/p95, cache hit rate, queue depth).
- **Docker & CI/CD**: Multi-stage [`Dockerfile`](Dockerfile), [`docker-compose.yml`](docker-compose.yml) (App + PostgreSQL 16 + Redis 7), and GitHub Actions [`.github/workflows/ci.yml`](.github/workflows/ci.yml).

---

## Quick Start (Local)

```bash
git clone https://github.com/Vaibhavi-2k3/trustfill.git
cd trustfill
npm install
npm run seed    # Generates sample 18-question enterprise Excel file
npm run build   # Builds frontend (dist/) and backend (dist-server/)
npm start       # Starts server on http://localhost:3001
```

Open **`http://localhost:3001`**, then either:
- Click **Create Account** (example password: `Shop@123`), **or**
- Click **Try a Demo Account** (`security@cloudvault.ai` / `Demo@123`).

### Development Mode
```bash
npm run dev     # API on :3001 + Vite HMR frontend on :5173
```

### Run with Docker (PostgreSQL 16 + Redis 7)
```bash
docker compose up --build
```

---

## Running Tests

```bash
npm run typecheck
npm run build:tests
npm test
```

The test suite (`node --test`) covers:
- Email validation & password policy edge cases (`6+ chars`, uppercase, number, `@` or `_`)
- Multi-format document parser (PDF, Word `.docx`, HTML, JSON, RTF, XML, TSV, text RFP question extraction)
- `scrypt` password hashing, JWT signing/tampering, and HMAC-SHA256 webhook verification
- O(1) LRU TTL cache eviction & prefix invalidation
- Queue exponential backoff & Dead-Letter Queue (DLQ) routing
- End-to-end HTTP integration tests: `401` auth protection, signup + duplicate `409`, RBAC `403`, cached RAG search, SQL-persisted LangGraph run (`4` policy changes, `3` old versions, `2` missing details, `8` ready answers), webhook delivery, and authenticated `.xlsx` export.

---

## Built-In Demo Scenario ("CloudVault AI")

Click **Try Sample (18 Qs)** to test TrustFill against pre-loaded company documents:
- `data/knowledge_base/security_policy_v2.md` (v2.1 — SOC 2 Type II, 30-day logs, 48h breach SLA)
- `data/knowledge_base/architecture_overview.md` (AWS VPC, daily backups, RPO/RTO, BYOK)
- `data/knowledge_base/data_processing_addendum.md` (v3.0 — GDPR/CCPA, 30-day subprocessor notice, AI zero data retention)
- `data/knowledge_base/trust_center_faq.md` (Bug bounty, cyber insurance, API/HMAC webhooks, PCI DSS)
- `data/knowledge_base/past_rfp_2025_acme.csv` (intentionally outdated 2025 answers to demonstrate conflict detection)

---

## Project Structure

```text
trustfill/
├── .github/workflows/ci.yml        # Typecheck, build, and test pipeline
├── db/postgres_schema.sql          # Production PostgreSQL 16 schema
├── data/
│   ├── knowledge_base/             # Sample SaaS policies & past RFP
│   └── sample_questionnaires/      # Generated 18-question Excel workbook
├── scripts/
│   └── generate-sample-xlsx.ts     # Sample Excel generator
├── server/
│   ├── app.ts                      # Express API, auth/RBAC, metrics & error handling
│   ├── cache.ts                    # TTL + O(1) LRU cache
│   ├── db.ts                       # SQLite WAL relational schema & transactions
│   ├── docParser.ts                # Multi-format parser (PDF, DOCX, HTML, JSON, RTF, XML, TSV)
│   ├── excel.ts                    # .xlsx/.csv/.tsv parser & styled multi-sheet exporter
│   ├── graph.ts                    # @langchain/langgraph StateGraph + interrupt()
│   ├── llm.ts                      # Local synthesizer + Gemini/OpenAI/Ollama adapter
│   ├── logger.ts                   # Structured JSON logger with x-request-id
│   ├── metrics.ts                  # Latency p50/p95 & Prometheus exporter
│   ├── queue.ts                    # Durable async job queue, retries & DLQ
│   ├── rag.ts                      # Section-aware chunker & hybrid BM25+vector index
│   ├── security.ts                 # scrypt, JWT, HMAC, email & password policy
│   └── store.ts                    # Transactional SQL repository for runs & rows
├── src/
│   ├── components/
│   │   ├── AuthPage.tsx            # Sign In / Create Account with live password rules
│   │   ├── Badges.tsx              # Plain-English status & document badges
│   │   ├── GraphVisualizer.tsx     # Step-by-step check pipeline view
│   │   ├── OpsPanel.tsx            # Activity, background tasks, alerts & logs
│   │   └── ReviewDrawer.tsx        # Tabbed editor, policy diff & check history
│   ├── api.ts                      # Typed API client with authenticated downloads
│   └── App.tsx                     # Main dashboard & navigation
├── tests/
│   ├── unit.test.ts                # Unit tests (security, cache, backoff)
│   └── integration.test.ts         # Full HTTP + SQL + LangGraph + Excel tests
├── Dockerfile
├── docker-compose.yml
└── .env.example
```

---

## Optional AI Providers

TrustFill works **with zero API keys** by default. Copy `.env.example` to `.env` or configure providers in **AI Settings**:
- `GEMINI_API_KEY` — Google Gemini (`gemini-2.0-flash`)
- `OPENAI_API_KEY` — OpenAI (`gpt-4o-mini`)
- `OLLAMA_BASE_URL` — Local Ollama server (auto-detected when running)

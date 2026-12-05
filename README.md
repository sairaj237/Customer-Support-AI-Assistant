# Customer Support AI Assistant

This is a Customer Support AI Assistant built as a technical challenge. It handles incoming customer support messages, classifies them, answers them using a RAG-powered knowledge base built from real company documents, and escalates to a human agent when necessary.

## Architecture

- **Frontend:** Next.js (App Router) + React + Tailwind CSS + react-markdown
- **Backend:** Next.js API Routes (`/api/chat`)
- **Database:** Supabase (PostgreSQL + pgvector)
- **Document Storage:** Supabase Storage (`documents` bucket) — upload PDFs, TXT, or Markdown directly from the Supabase Dashboard
- **RAG Ingestion:** Supabase Edge Function (`process-document`) — triggered automatically on upload, extracts text and hyperlinks from PDFs via `unpdf`, splits into overlapping chunks, embeds with `gte-small` via `Supabase.ai.Session` (384-dim), upserts into `knowledge_base`
- **RAG Retrieval:** Supabase Edge Function (`retrieve`) — embeds the query with the same `gte-small` session, runs cosine similarity search via `pgvector`, returns top-3 chunks with citations
- **Triage/Classification:** TypeSafe AI Jev model via OpenRouter Decisions API (`~typesafe/jev-latest`)
- **AI/LLM:** OpenRouter (`openrouter/auto:free`) via `ai` SDK for response generation
- **Automation:** n8n Webhook for escalation events

## Setup Instructions

### 1. Supabase Setup
1. Create a new Supabase project.
2. Go to the SQL Editor in your Supabase dashboard.
3. Run all migrations in order:
   - `00001_initial_schema.sql` — conversations, messages, escalations tables
   - `00002_jev_triage.sql` — triage columns on escalations, ticket_triage table
   - `00003_rag.sql` — pgvector extension, documents table, knowledge_base table, match_knowledge RPC

Alternatively, use the Supabase CLI: `npx supabase db push`

### 2. n8n Setup

n8n handles everything that happens *after* a ticket is escalated. When the chat route decides a ticket needs a human, it fires a webhook to n8n carrying the full triage payload (department, urgency score, sentiment score, escalation probability). n8n then takes over — routing to the right Slack channel, creating a Jira ticket, sending an email alert, or any other downstream action — without the Next.js app needing to know about any of it.

1. Open your n8n instance.
2. Click "Import from File" and select `n8n-escalation-workflow.json` from this repository.
3. Activate the workflow.
4. Open the Webhook node and copy the **Test URL** or **Production URL**.

### 3. Deploy Edge Functions

Two Edge Functions handle the RAG pipeline — `process-document` for ingestion and `retrieve` for query-time retrieval. Both use `Supabase.ai.Session('gte-small')` so ingestion and retrieval always use the same model.

1. Link your project:
   ```bash
   npx supabase link --project-ref <your-project-ref>
   npx supabase login
   ```
2. Deploy both functions:
   ```bash
   npx supabase functions deploy process-document
   npx supabase functions deploy retrieve
   ```
3. In the Supabase Dashboard, go to **Integrations → Database Webhooks** and create a webhook:
   - **Table:** `storage.objects`
   - **Event:** `INSERT`
   - **Type:** Edge function process
   - **URL:** `https://<your-project-ref>.supabase.co/functions/v1/process-document`
   - **Headers:** `Authorization: Bearer <your-anon-key>`

### 4. Upload Company Documents
Go to **Supabase Dashboard → Storage → documents** and upload any `.pdf`, `.txt`, or `.md` file. The `process-document` Edge Function triggers automatically, extracts text and hyperlinks, chunks the content, embeds it, and stores vectors in `knowledge_base`. Monitor progress in the `documents` table (`pending → processing → done`).

> **Tip:** Upload one document at a time and wait for `done` before uploading the next. The `gte-small` model takes a few seconds to warm up on cold starts and concurrent uploads may time out.

### 5. Application Setup
1. Clone this repository.
2. Run `npm install` in the root directory.
3. Create a `.env.local` file with the following variables:
   ```env
   NEXT_PUBLIC_SUPABASE_URL=your_supabase_url
   NEXT_PUBLIC_SUPABASE_ANON_KEY=your_supabase_anon_key
   OPENROUTER_API_KEY=your_openrouter_api_key
   N8N_WEBHOOK_URL=your_n8n_webhook_url
   ```
4. Run the development server: `npm run dev`
5. Open [http://localhost:3000](http://localhost:3000) to view the application.

## How it works

**Chat flow:**
1. User message → saved to Supabase
2. `classifyTicket()` calls Jev with 4 questions in one request: department, urgency (1–5), sentiment (0–2), escalation probability
3. `shouldEscalate()` checks: `escalationProbability >= 0.7` OR `urgencyScore >= 4` OR `sentimentScore >= 1.5`
4. **Escalation path:** updates conversation status, inserts enriched escalation record, fires n8n webhook
5. **Normal path:** calls `retrieve` Edge Function → embeds query with `gte-small` → pgvector cosine similarity returns top-3 chunks → chunks injected into LLM system prompt → AI response generated, saved, and returned with citations

**Document ingestion (outside the chat flow):**
1. File uploaded to `documents` Storage bucket via Supabase Dashboard
2. Storage webhook fires the `process-document` Edge Function
3. Edge Function downloads the file, extracts plain text and hyperlink annotations via `unpdf`
4. Text is split into ~500-char overlapping chunks
5. Each chunk is embedded with `gte-small` via `Supabase.ai.Session`
6. Chunks inserted into `knowledge_base` with their links; `documents` row updated to `done`

If the Jev API is down, a safe fallback is used (`department: general`, urgency 3, sentiment 1, escalation 0.5) — all below escalation thresholds. If the `retrieve` function returns no chunks, the LLM falls back to a generic response.

***REMOVED***


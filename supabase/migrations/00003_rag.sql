-- Migration: RAG pipeline
-- Enables pgvector, creates the knowledge_base and documents tables,
-- Storage bucket, and the match_knowledge RPC for cosine similarity search.

-- ─── pgvector ───────────────────────────────────────────────────────────────

CREATE EXTENSION IF NOT EXISTS vector;

-- ─── Storage bucket ─────────────────────────────────────────────────────────

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'documents',
  'documents',
  false,
  52428800,
  ARRAY['text/plain', 'text/markdown', 'application/pdf', 'application/octet-stream']
)
ON CONFLICT (id) DO NOTHING;

-- ─── documents table ────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.documents (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  storage_path TEXT NOT NULL UNIQUE,
  file_name    TEXT NOT NULL,
  mime_type    TEXT,
  status       TEXT NOT NULL DEFAULT 'pending',
  error        TEXT,
  chunk_count  INT DEFAULT 0,
  created_at   TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc', now()) NOT NULL,
  updated_at   TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc', now()) NOT NULL
);

ALTER TABLE public.documents ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Allow anonymous select on documents"  ON public.documents FOR SELECT USING (true);
CREATE POLICY "Allow anonymous insert on documents"  ON public.documents FOR INSERT WITH CHECK (true);
CREATE POLICY "Allow anonymous update on documents"  ON public.documents FOR UPDATE USING (true);

-- ─── knowledge_base table ───────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.knowledge_base (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id  UUID REFERENCES public.documents(id) ON DELETE CASCADE,
  chunk_index  INT,
  title        TEXT NOT NULL,
  content      TEXT NOT NULL,
  links        TEXT[] DEFAULT '{}',
  embedding    vector(384),
  created_at   TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc', now()) NOT NULL,
  updated_at   TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc', now()) NOT NULL,
  UNIQUE (document_id, chunk_index)
);

CREATE INDEX IF NOT EXISTS knowledge_base_embedding_idx
  ON public.knowledge_base
  USING ivfflat (embedding vector_cosine_ops)
  WITH (lists = 10);

ALTER TABLE public.knowledge_base ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Allow anonymous select on knowledge_base" ON public.knowledge_base FOR SELECT USING (true);
CREATE POLICY "Allow anonymous insert on knowledge_base" ON public.knowledge_base FOR INSERT WITH CHECK (true);
CREATE POLICY "Allow anonymous update on knowledge_base" ON public.knowledge_base FOR UPDATE USING (true);

-- ─── Storage RLS (policies already exist from prior migration) ──────────────
-- CREATE POLICY "Allow anonymous uploads to documents bucket" ...
-- CREATE POLICY "Allow anonymous reads from documents bucket" ...

-- ─── match_knowledge RPC ────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION match_knowledge (
  query_embedding vector(384),
  match_count     int DEFAULT 3,
  match_threshold float DEFAULT 0.3
)
RETURNS TABLE (id UUID, title TEXT, content TEXT, links TEXT[], similarity FLOAT)
LANGUAGE sql STABLE AS $$
  SELECT id, title, content, links,
    1 - (embedding <=> query_embedding) AS similarity
  FROM public.knowledge_base
  WHERE 1 - (embedding <=> query_embedding) > match_threshold
  ORDER BY embedding <=> query_embedding
  LIMIT match_count;
$$;

/**
 * process-document — Supabase Edge Function
 *
 * Triggered by a Supabase Storage webhook (object INSERT event on the
 * 'documents' bucket).  It:
 *   1. Downloads the uploaded file from Storage using the service-role key
 *   2. Extracts plain text (supports .txt, .md, and .pdf via unpdf)
 *   3. Splits the text into overlapping chunks
 *   4. Embeds each chunk with Supabase's built-in AI inference API
 *      (gte-small, 384-dim — no external API or key required)
 *
 * Required secrets (set via `supabase secrets set`):
 *   SUPABASE_URL              — injected automatically by Supabase
 *   SUPABASE_SERVICE_ROLE_KEY — injected automatically by Supabase
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

const HF_MODEL = 'gte-small'; // Supabase built-in model, 384-dim, no external API needed

const CHUNK_SIZE = 500;      // characters per chunk
const CHUNK_OVERLAP = 50;    // character overlap between chunks

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface StorageWebhookPayload {
  type: 'INSERT' | 'UPDATE' | 'DELETE';
  table: string;
  record: {
    bucket_id: string;
    name: string;        // storage path, e.g. "my-doc.pdf"
    metadata?: { mimetype?: string };
  };
}

// ---------------------------------------------------------------------------
// Text extraction
// ---------------------------------------------------------------------------

async function extractText(buffer: ArrayBuffer, mimeType: string): Promise<{ text: string; links: string[] }> {
  if (mimeType === 'application/pdf') {
    const { getDocumentProxy, extractText: pdfExtractText, extractLinks } = await import('https://esm.sh/unpdf@latest');
    const pdf = await getDocumentProxy(new Uint8Array(buffer));
    const { text } = await pdfExtractText(pdf, { mergePages: true });
    const { links } = await extractLinks(pdf);
    // links is string[][] (per page) — flatten and deduplicate
    const allLinks = [...new Set(links.flat().filter((l) => l.startsWith('http')))];
    return { text, links: allLinks };
  }
  return { text: new TextDecoder().decode(buffer), links: [] };
}

// ---------------------------------------------------------------------------
// Chunking
// ---------------------------------------------------------------------------

function chunkText(text: string): string[] {
  const chunks: string[] = [];
  // Split on paragraph boundaries first, then enforce size limit
  const paragraphs = text.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);

  let current = '';
  for (const para of paragraphs) {
    if (current.length + para.length + 2 > CHUNK_SIZE && current.length > 0) {
      chunks.push(current.trim());
      // Carry overlap: last CHUNK_OVERLAP chars of the previous chunk
      current = current.slice(-CHUNK_OVERLAP) + '\n\n' + para;
    } else {
      current = current ? current + '\n\n' + para : para;
    }
  }
  if (current.trim()) chunks.push(current.trim());

  return chunks;
}

// ---------------------------------------------------------------------------
// Embedding — uses Supabase's built-in AI inference (no external API needed)
// ---------------------------------------------------------------------------

// Session is created once and reused across requests
const session = new (Supabase as any).ai.Session(HF_MODEL);

async function embedChunks(chunks: string[]): Promise<number[][]> {
  const embeddings: number[][] = [];
  for (const chunk of chunks) {
    const embedding = await session.run(chunk, { mean_pool: true, normalize: true });
    embeddings.push(Array.from(embedding as number[]));
  }
  return embeddings;
}

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

Deno.serve(async (req: Request) => {
  try {
    const payload: StorageWebhookPayload = await req.json();

    // Only process new file uploads in the documents bucket
    if (payload.type !== 'INSERT' || payload.record?.bucket_id !== 'documents') {
      return new Response('ignored', { status: 200 });
    }

    const storagePath = payload.record.name;

    // Ignore Supabase's internal placeholder file
    if (storagePath === '.emptyFolderPlaceholder' || storagePath.endsWith('/.emptyFolderPlaceholder')) {
      return new Response('ignored', { status: 200 });
    }
    const fileName = storagePath.split('/').pop() ?? storagePath;
    const mimeType =
      payload.record.metadata?.mimetype ??
      (fileName.endsWith('.pdf') ? 'application/pdf' : 'text/plain');

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

    const supabase = createClient(supabaseUrl, serviceRoleKey);

    // ── 1. Upsert documents row (pending) ──────────────────────────────────
    const { data: docRow, error: docInsertError } = await supabase
      .from('documents')
      .upsert(
        { storage_path: storagePath, file_name: fileName, mime_type: mimeType, status: 'processing' },
        { onConflict: 'storage_path' },
      )
      .select('id')
      .single();

    if (docInsertError || !docRow) {
      console.error('Failed to upsert document row:', docInsertError);
      return new Response('db error', { status: 500 });
    }

    const documentId: string = docRow.id;

    // ── 2. Download file from Storage ──────────────────────────────────────
    const { data: fileData, error: downloadError } = await supabase
      .storage
      .from('documents')
      .download(storagePath);

    if (downloadError || !fileData) {
      await supabase.from('documents').update({ status: 'error', error: downloadError?.message }).eq('id', documentId);
      return new Response('download error', { status: 500 });
    }

    // ── 3. Extract text ────────────────────────────────────────────────────
    const buffer = await fileData.arrayBuffer();
    let text: string;
    let docLinks: string[] = [];
    try {
      const extracted = await extractText(buffer, mimeType);
      text = extracted.text;
      docLinks = extracted.links;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await supabase.from('documents').update({ status: 'error', error: `text extraction: ${msg}` }).eq('id', documentId);
      return new Response('extraction error', { status: 500 });
    }

    // ── 4. Chunk ───────────────────────────────────────────────────────────
    const chunks = chunkText(text);
    if (chunks.length === 0) {
      await supabase.from('documents').update({ status: 'error', error: 'no text extracted' }).eq('id', documentId);
      return new Response('no chunks', { status: 200 });
    }

    // ── 5. Embed ───────────────────────────────────────────────────────────
    let embeddings: number[][];
    try {
      embeddings = await embedChunks(chunks);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await supabase.from('documents').update({ status: 'error', error: `embedding: ${msg}` }).eq('id', documentId);
      return new Response('embedding error', { status: 500 });
    }

    // ── 6. Upsert chunks into knowledge_base ──────────────────────────────
    const rows = chunks.map((content, i) => ({
      document_id: documentId,
      chunk_index: i,
      title: `${fileName} [${i + 1}/${chunks.length}]`,
      content,
      embedding: embeddings[i],
      links: docLinks,  // same links stored on every chunk of the document
      updated_at: new Date().toISOString(),
    }));

    // Delete stale chunks from a previous version of this document first
    await supabase.from('knowledge_base').delete().eq('document_id', documentId);

    const { error: upsertError } = await supabase.from('knowledge_base').insert(rows);
    if (upsertError) {
      await supabase.from('documents').update({ status: 'error', error: `upsert: ${upsertError.message}` }).eq('id', documentId);
      return new Response('upsert error', { status: 500 });
    }

    // ── 7. Mark document as done ───────────────────────────────────────────
    await supabase
      .from('documents')
      .update({ status: 'done', chunk_count: chunks.length, updated_at: new Date().toISOString() })
      .eq('id', documentId);

    console.log(`[process-document] ${fileName}: ${chunks.length} chunks embedded and stored.`);
    return new Response(JSON.stringify({ document_id: documentId, chunks: chunks.length }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });

  } catch (err) {
    console.error('[process-document] Unhandled error:', err);
    return new Response('internal error', { status: 500 });
  }
});

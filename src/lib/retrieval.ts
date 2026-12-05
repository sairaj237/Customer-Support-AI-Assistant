/**
 * retrieval.ts
 *
 * Calls the Supabase `retrieve` Edge Function which:
 *   1. Embeds the query with gte-small (same model used during ingestion)
 *   2. Runs cosine similarity search via pgvector match_knowledge RPC
 *   3. Returns the top-k chunks as context + citations
 */

export interface Citation {
  title: string;
  urls: string[];
}

export interface RetrievalResult {
  context: string;
  citations: Citation[];
}

const RETRIEVE_URL = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/functions/v1/retrieve`;
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

export async function retrieveContext(query: string): Promise<RetrievalResult> {
  try {
    const res = await fetch(RETRIEVE_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ANON_KEY}`,
      },
      body: JSON.stringify({ query }),
    });

    if (!res.ok) {
      console.warn('[retrieval] retrieve function returned', res.status);
      return { context: '', citations: [] };
    }

    return await res.json() as RetrievalResult;
  } catch (err) {
    console.warn('[retrieval] retrieve function failed:', err);
    return { context: '', citations: [] };
  }
}

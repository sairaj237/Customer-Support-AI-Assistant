/**
 * retrieve — Supabase Edge Function
 *
 * Embeds the query with gte-small (same model as process-document) and
 * runs the pgvector similarity search in one call. Returns context chunks
 * and citations to the Next.js API route.
 *
 * POST body: { query: string }
 * Response:  { context: string, citations: Citation[] }
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const session = new (Supabase as any).ai.Session('gte-small');

const isUsefulLink = (url: string) =>
  !url.includes('/login') &&
  !url.includes('/register') &&
  !url.includes('stripe.com/docs/api') &&
  !url.includes('stripe.com/go/') &&
  !url.includes('stripe.com/privacy') &&
  url !== 'https://stripe.com/' &&
  url !== 'https://support.stripe.com/';

Deno.serve(async (req: Request) => {
  const { query } = await req.json();

  if (!query) {
    return new Response(JSON.stringify({ context: '', citations: [] }), { status: 200 });
  }

  const embedding = Array.from(
    await session.run(query, { mean_pool: true, normalize: true }) as number[]
  );

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  );

  const { data, error } = await supabase.rpc('match_knowledge', {
    query_embedding: embedding,
    match_count: 3,
    match_threshold: 0.3,
  });

  if (error || !data?.length) {
    return new Response(JSON.stringify({ context: '', citations: [] }), { status: 200 });
  }

  const context = data
    .map((c: any) => `### ${c.title}\n${c.content}`)
    .join('\n\n');

  const citations = data.map((c: any) => ({
    title: c.title,
    urls: (c.links ?? []).filter(isUsefulLink),
  }));

  return new Response(JSON.stringify({ context, citations }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
});

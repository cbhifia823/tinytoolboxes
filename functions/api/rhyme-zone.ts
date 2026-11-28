// Cloudflare Pages Function for /api/rhyme-zone. Zo serves the same route from
// routes/api/api-rhyme-zone.ts; both use lookupWords so they answer identically.
import { lookupWords } from "../../routes/api/api-rhyme-zone";

export async function onRequestGet({ request }: { request: Request }): Promise<Response> {
  const url = new URL(request.url);
  const { status, body } = await lookupWords(url.searchParams.get("word"), url.searchParams.get("mode"));
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

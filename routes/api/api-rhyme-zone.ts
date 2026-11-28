import type { Context } from "hono";

type Mode = "rhymes" | "near" | "synonyms" | "antonyms" | "related";

type DatamuseWord = {
  word: string;
  score?: number;
  tags?: string[];
  numSyllables?: number;
};

const MODE_TO_PARAM: Record<Mode, string> = {
  rhymes: "rel_rhy",
  near: "rel_nry",
  synonyms: "rel_syn",
  antonyms: "rel_ant",
  related: "rel_trg",
};

function normalizeWord(input: string | null): string {
  return (input ?? "").trim().toLowerCase();
}

function normalizeMode(input: string | null): Mode {
  if (input && input in MODE_TO_PARAM) return input as Mode;
  return "rhymes";
}

// Shared with functions/api/rhyme-zone.ts (Cloudflare Pages), so both hosts answer the same way.
export async function lookupWords(rawWord: string | null, rawMode: string | null): Promise<{ status: number; body: unknown }> {
  const word = normalizeWord(rawWord);
  const mode = normalizeMode(rawMode);

  if (!word) {
    return { status: 400, body: { error: "Missing word" } };
  }

  if (word.length > 60) {
    return { status: 400, body: { error: "Word is too long" } };
  }

  const url = new URL("https://api.datamuse.com/words");
  url.searchParams.set(MODE_TO_PARAM[mode], word);
  url.searchParams.set("md", "p");
  url.searchParams.set("max", "30");

  let response: Response;
  try {
    response = await fetch(url, {
      headers: {
        Accept: "application/json",
      },
    });
  } catch {
    return { status: 502, body: { error: "Failed to fetch word data" } };
  }

  if (!response.ok) {
    return { status: 502, body: { error: "Failed to fetch word data" } };
  }

  const items = (await response.json()) as DatamuseWord[];
  const results = items.map((item) => ({
    word: item.word,
    score: item.score ?? 0,
    tags: item.tags ?? [],
    syllables: item.numSyllables ?? null,
    partOfSpeech: item.tags?.find((tag) => ["n", "v", "adj", "adv", "pron", "prep", "conj", "det", "p", "u"].includes(tag)) ?? null,
  }));

  return {
    status: 200,
    body: {
      query: word,
      mode,
      count: results.length,
      results,
    },
  };
}

export default async (c: Context) => {
  const { status, body } = await lookupWords(c.req.query("word") ?? null, c.req.query("mode") ?? null);
  return c.json(body, status as 200);
};

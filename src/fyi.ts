/**
 * Enrichment stage: pull every self-hosted / security.txt program from the
 * bugbounty.fyi MCP directory (keyless, read-only) so we can cross-check
 * against our own discovery and surface web3 programs missing from DefiLlama.
 */
import path from "node:path";
import { DATA_DIR, ensureDirs, sleep, writeJson } from "./lib.ts";
import type { FyiProgram } from "./types.ts";

const MCP_URL = "https://mcp.bugbounty.fyi/";
let rpcId = 1;

type SearchResponse = {
  total?: number;
  programs?: FyiProgram[];
  next_cursor?: string | null;
};

async function searchPrograms(args: Record<string, unknown>): Promise<SearchResponse> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch(MCP_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: rpcId++,
          method: "tools/call",
          params: { name: "search_programs", arguments: args },
        }),
        signal: AbortSignal.timeout(30_000),
      });
      const payload = (await res.json()) as {
        result?: { structuredContent?: SearchResponse; content?: Array<{ text?: string }> };
        error?: unknown;
      };
      if (payload.result?.structuredContent) return payload.result.structuredContent;
      const text = payload.result?.content?.[0]?.text;
      if (text) return JSON.parse(text) as SearchResponse;
      throw new Error(`unexpected MCP payload: ${JSON.stringify(payload).slice(0, 300)}`);
    } catch (error) {
      lastError = error;
      await sleep(700 * (attempt + 1));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/**
 * The MCP caps pagination at 500 rows per query, so the big self-hosted
 * bucket is swept with several sort orders and merged.
 */
const QUERIES: Array<{ platform: string; kind: string; sorts: string[] }> = [
  { platform: "self", kind: "bounty", sorts: ["reward", "newest", "name", "recently_changed", "most_targets"] },
  { platform: "securitytxt", kind: "bounty", sorts: ["reward"] },
  { platform: "self", kind: "may_pay", sorts: ["reward"] },
  { platform: "securitytxt", kind: "may_pay", sorts: ["reward"] },
];

async function main(): Promise<void> {
  await ensureDirs();
  const seen = new Map<string, FyiProgram>();
  for (const query of QUERIES) {
    for (const sort of query.sorts) {
      let cursor: string | undefined;
      let pages = 0;
      let total = 0;
      let added = 0;
      while (true) {
        pages++;
        const res = await searchPrograms({
          platform: query.platform,
          kind: query.kind,
          sort,
          limit: 25,
          detail: "full",
          ...(cursor ? { cursor } : {}),
        });
        if (pages === 1) total = res.total ?? 0;
        const programs = res.programs ?? [];
        for (const p of programs) {
          if (!seen.has(p.slug)) {
            seen.set(p.slug, { ...p, platform_query: query.platform });
            added++;
          }
        }
        cursor = res.next_cursor ?? undefined;
        if (!cursor || programs.length === 0) break;
        await sleep(120);
      }
      console.log(
        `[fyi] ${query.platform}/${query.kind} sort=${sort}: total=${total} pages=${pages} new=${added} have=${seen.size}`,
      );
    }
  }
  const all = [...seen.values()];
  await writeJson(path.join(DATA_DIR, "fyi-programs.json"), all);
  console.log(`[fyi] stored ${all.length} unique programs`);
}

main().catch((error) => {
  console.error("[fyi] failed:", error);
  process.exitCode = 1;
});

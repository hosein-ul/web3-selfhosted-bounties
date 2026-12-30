/**
 * Directory enrichment #2: widen the bugbounty.fyi Web3 slice using
 * free-text queries (which also match scope targets) and pull per-program
 * details (how to report, tracked_since, security.txt state, summary).
 */
import path from "node:path";
import { DATA_DIR, ensureDirs, mapPool, readJson, sleep, writeJson } from "./lib.ts";
import type { FyiProgram } from "./types.ts";

const MCP_URL = "https://mcp.bugbounty.fyi/";
let rpcId = 0;

async function callTool<T = Record<string, unknown>>(name: string, args: Record<string, unknown>): Promise<T> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch(MCP_URL, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name, arguments: args } }),
        signal: AbortSignal.timeout(30_000),
      });
      const payload = (await res.json()) as {
        result?: { structuredContent?: T; content?: Array<{ text?: string }> };
      };
      if (payload.result?.structuredContent) return payload.result.structuredContent;
      const text = payload.result?.content?.[0]?.text ?? "";
      if (text.trim().startsWith("{")) return JSON.parse(text) as T;
      throw new Error(text.slice(0, 200) || "empty MCP response");
    } catch (error) {
      lastError = error;
      await sleep(500 * (attempt + 1));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

const WEB3_QUERIES = [
  "ethereum", "solana", "bitcoin", "blockchain", "smart contract", "defi", "web3", "wallet",
  "stablecoin", "nft", "crypto", "cross-chain", "solidity", "evm", "layer 2", "rollup", "staking",
  "validator", "dex", "bridge",
];

type SearchResult = { total?: number; programs?: FyiProgram[]; next_cursor?: string | null };

async function searchAll(args: Record<string, unknown>): Promise<FyiProgram[]> {
  const out: FyiProgram[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 25; page++) {
    const res = await callTool<SearchResult>("search_programs", {
      ...args,
      limit: 25,
      detail: "compact",
      ...(cursor ? { cursor } : {}),
    });
    const programs = res.programs ?? [];
    out.push(...programs);
    cursor = res.next_cursor ?? undefined;
    if (!cursor || programs.length === 0) break;
    await sleep(80);
  }
  return out;
}

export type FyiDetail = {
  slug: string;
  name: string;
  domain: string;
  platform: string;
  kind: string;
  rewardMinUsd: number | null;
  rewardMaxUsd: number | null;
  currency: string;
  launched: string | null;
  trackedSince: string | null;
  safeHarbour: string;
  howToReport: { method?: string; address?: string; instruction?: string } | null;
  securityTxtUrl: string | null;
  securityTxtState: string | null;
  publicDisclosure: string | null;
  targetsInScope: number | null;
  topTargets: string[];
  officialUrl: string;
  fyiPage: string;
  summary: string;
  web3Queries: string[];
};

type ProgramDetail = {
  slug: string;
  name: string;
  domain?: string;
  platform?: string;
  kind?: string;
  reward_min?: number | null;
  reward_max_usd?: number | null;
  currency?: string;
  launched?: string | null;
  tracked_since?: string | null;
  safe_harbour?: string;
  how_to_report?: { method?: string; address?: string; instruction?: string } | null;
  security_txt?: { url?: string; state?: string } | null;
  public_disclosure?: string | null;
  targets_in_scope?: number | null;
  targets?: Array<{ target?: string; type?: string }>;
  official_url?: string;
  page?: string;
  summary?: string;
};

const DETAIL_CONCURRENCY = 4;

async function main(): Promise<void> {
  await ensureDirs();
  const programsFile = path.join(DATA_DIR, "fyi-programs.json");
  const basePrograms = await readJson<FyiProgram[]>(programsFile, []);
  if (basePrograms.length === 0) throw new Error("run src/fyi.ts first");

  // 1) web3 free-text queries (matches names, domains and scope targets)
  const queryHits = new Map<string, Set<string>>();
  const extraPrograms = new Map<string, FyiProgram>();
  const knownSlugs = new Set(basePrograms.map((p) => p.slug));

  for (const query of WEB3_QUERIES) {
    for (const platform of ["self", "securitytxt"]) {
      try {
        const found = await searchAll({ platform, kind: "bounty", query });
        for (const program of found) {
          let set = queryHits.get(program.slug);
          if (!set) {
            set = new Set();
            queryHits.set(program.slug, set);
          }
          set.add(query);
          if (!knownSlugs.has(program.slug) && !extraPrograms.has(program.slug)) {
            extraPrograms.set(program.slug, { ...program, platform_query: platform });
          }
        }
      } catch (error) {
        console.log(`[enrich] query "${query}" (${platform}) failed: ${(error as Error).message}`);
      }
      await sleep(100);
    }
  }
  console.log(`[enrich] query hits: ${queryHits.size} programs (${extraPrograms.size} new)`);

  const mergedPrograms = [...basePrograms, ...extraPrograms.values()];
  await writeJson(programsFile, mergedPrograms);

  // 2) which programs count as Web3: regex on name/domain/official_url, contract
  //    targets, DefiLlama domain match, or a web3 free-text query hit.
  const domains = await readJson<Array<{ domain: string }>>(path.join(DATA_DIR, "domains.json"), []);
  const dlDomains = new Set(domains.map((d) => d.domain));
  const baseDomain = (host: string): string => {
    const labels = host.split(".");
    return labels.length > 2 ? labels.slice(-2).join(".") : host;
  };
  const dlBase = new Set(domains.map((d) => baseDomain(d.domain)));
  const WEB3_RE =
    /\b(web3|web\s?3|crypto|ethereum|solana|bitcoin|blockchain|defi|dex|nft|wallet|swap|staking|stake|bridge|dao|rollup|zk|oracle|validator|smart[- ]?contract|stablecoin|usdc|usdt|yield|lending|borrow|vault|perpetual|perp|amm|liquidity|restaking|relayer|mev|erc-?\d+|evm|cosmos|polkadot|sui|aptos|tron|arbitrum|optimism|polygon|avalanche|hyperliquid|monad|berachain|linea|scroll|zksync|starknet|celestia|eigenlayer|chainlink|uniswap|aave|makerdao|curve|compound|opensea|metamask|coinbase|binance|kraken|okx|bybit|kucoin|bitfinex|gemini|ledger|trezor|gnosis|dapp|onchain|on-chain|airdrop|finance|exchange|protocol|network|coins?|tokens?|trade|trading|markets?|rwa|satoshi|zcash|flexa|dfinity|polymesh|mysten|firo)\b/i;

  const web3Slugs = new Set<string>();
  for (const p of mergedPrograms) {
    if (p.kind !== "bounty" && p.kind !== "may_pay") continue;
    if (p.platform !== "self" && p.platform !== "securitytxt") continue;
    const domain = (p.domain ?? "").toLowerCase().replace(/^www\./, "");
    const isWeb3 =
      (domain && (dlDomains.has(domain) || dlBase.has(baseDomain(domain)))) ||
      (p.targets_by_type?.contract ?? 0) > 0 ||
      WEB3_RE.test(`${p.name} ${p.domain ?? ""} ${p.official_url ?? ""}`) ||
      queryHits.has(p.slug);
    if (isWeb3) web3Slugs.add(p.slug);
  }
  console.log(`[enrich] web3 self-hosted candidates: ${web3Slugs.size}`);

  // 3) per-program details
  const slugs = [...web3Slugs];
  const details = await mapPool(slugs, DETAIL_CONCURRENCY, async (slug): Promise<FyiDetail | null> => {
    try {
      const res = await callTool<{ program?: ProgramDetail }>("get_program", { program: slug, detail: "compact", targets_limit: 5 });
      const p = res.program;
      if (!p) return null;
      return {
        slug: p.slug ?? slug,
        name: p.name ?? "",
        domain: p.domain ?? "",
        platform: p.platform ?? "",
        kind: p.kind ?? "",
        rewardMinUsd: p.reward_min ?? null,
        rewardMaxUsd: p.reward_max_usd ?? null,
        currency: p.currency ?? "",
        launched: p.launched ?? null,
        trackedSince: p.tracked_since ?? null,
        safeHarbour: p.safe_harbour ?? "",
        howToReport: p.how_to_report ?? null,
        securityTxtUrl: p.security_txt?.url ?? null,
        securityTxtState: p.security_txt?.state ?? null,
        publicDisclosure: p.public_disclosure ?? null,
        targetsInScope: p.targets_in_scope ?? null,
        topTargets: (p.targets ?? []).map((t) => `${t.target ?? ""}${t.type ? ` (${t.type})` : ""}`).slice(0, 5),
        officialUrl: p.official_url ?? "",
        fyiPage: p.page ?? `https://bugbounty.fyi/programs/${p.slug ?? slug}`,
        summary: p.summary ?? "",
        web3Queries: [...(queryHits.get(slug) ?? [])].slice(0, 6),
      };
    } catch (error) {
      console.log(`[enrich] detail failed for ${slug}: ${(error as Error).message}`);
      return null;
    }
  });
  const detailList = details.filter((d): d is FyiDetail => d !== null);
  await writeJson(path.join(DATA_DIR, "fyi-details.json"), detailList);
  await writeJson(path.join(DATA_DIR, "fyi-web3-slugs.json"), [...web3Slugs]);
  console.log(`[enrich] stored details for ${detailList.length}/${slugs.length} programs`);
}

main().catch((error) => {
  console.error("[enrich] failed:", error);
  process.exitCode = 1;
});

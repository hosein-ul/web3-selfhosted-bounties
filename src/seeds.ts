/**
 * Seed stage: pull every protocol listed on DefiLlama and normalize its
 * website URL into a deduplicated domain list for the scanner.
 */
import path from "node:path";
import { BROWSER_UA, DATA_DIR, ensureDirs, normalizeHost, sleep, writeJson } from "./lib.ts";
import type { DomainEntry } from "./types.ts";

const LLAMA_PROTOCOLS_URL = "https://api.llama.fi/protocols";

const SKIP_HOSTS = new Set([
  "twitter.com",
  "x.com",
  "discord.com",
  "discord.gg",
  "t.me",
  "telegram.me",
  "telegram.org",
  "github.com",
  "youtube.com",
  "youtu.be",
  "instagram.com",
  "facebook.com",
  "linkedin.com",
  "reddit.com",
  "medium.com",
  "docs.google.com",
  "forms.gle",
  "linktr.ee",
  "warpcast.com",
  "notion.so",
  "gitbook.io",
]);

export type LlamaProtocol = {
  name: string;
  slug: string;
  url?: string;
  twitter?: string;
  listedAt?: number;
  tvl?: number | null;
  category?: string;
  chains?: string[];
  audits?: string | number | null;
  symbol?: string;
};

function parseAudits(value: LlamaProtocol["audits"]): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function toHost(rawUrl: string): string | null {
  try {
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
    const u = new URL(withScheme);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    const host = normalizeHost(u.hostname);
    if (!host || !host.includes(".")) return null;
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return null;
    if (SKIP_HOSTS.has(host)) return null;
    return host;
  } catch {
    return null;
  }
}

async function fetchLlamaProtocols(attempts = 5): Promise<LlamaProtocol[]> {
  let lastError: unknown = null;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(LLAMA_PROTOCOLS_URL, {
        signal: AbortSignal.timeout(45_000),
        headers: { "user-agent": BROWSER_UA, accept: "application/json" },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as unknown;
      if (!Array.isArray(data)) throw new Error("unexpected payload");
      return data as LlamaProtocol[];
    } catch (error) {
      lastError = error;
      console.warn(`[seeds] DefiLlama attempt ${i + 1} failed: ${(error as Error).message}`);
      await sleep(1500 * (i + 1));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

async function main(): Promise<void> {
  await ensureDirs();
  const protocolsFile = path.join(DATA_DIR, "protocols.json");
  const domainsFile = path.join(DATA_DIR, "domains.json");

  const raw = await fetchLlamaProtocols();
  console.log(`[seeds] DefiLlama returned ${raw.length} protocols`);

  const trimmed: LlamaProtocol[] = raw.map((p) => ({
    name: p.name,
    slug: p.slug,
    url: p.url ?? "",
    twitter: p.twitter ?? "",
    listedAt: typeof p.listedAt === "number" ? p.listedAt : undefined,
    tvl: typeof p.tvl === "number" ? p.tvl : null,
    category: p.category ?? "",
    chains: Array.isArray(p.chains) ? p.chains : [],
    audits: p.audits ?? 0,
    symbol: p.symbol ?? "",
  }));
  await writeJson(protocolsFile, trimmed);

  const byDomain = new Map<string, DomainEntry>();
  let withUrl = 0;
  let skipped = 0;

  for (const p of trimmed) {
    if (!p.url) continue;
    withUrl++;
    const host = toHost(p.url);
    if (!host) {
      skipped++;
      continue;
    }
    const tvl = typeof p.tvl === "number" && Number.isFinite(p.tvl) ? p.tvl : 0;
    const listedAt = typeof p.listedAt === "number" ? p.listedAt : null;
    const entry = byDomain.get(host);
    if (!entry) {
      byDomain.set(host, {
        domain: host,
        url: p.url,
        name: p.name,
        names: [p.name],
        slugs: [p.slug],
        maxTvl: tvl,
        sumTvl: tvl,
        category: p.category ?? "",
        categories: p.category ? [p.category] : [],
        latestListedAt: listedAt,
        twitter: p.twitter || null,
        audits: parseAudits(p.audits),
        chains: p.chains ?? [],
        protocolCount: 1,
        source: "defillama",
      });
    } else {
      entry.names.push(p.name);
      entry.slugs.push(p.slug);
      if (tvl > entry.maxTvl) {
        entry.maxTvl = tvl;
        entry.name = p.name;
        entry.url = p.url;
      }
      entry.sumTvl += tvl;
      if (p.category && !entry.categories.includes(p.category)) entry.categories.push(p.category);
      entry.category = entry.categories[0] ?? "";
      if (listedAt !== null && (entry.latestListedAt === null || listedAt > entry.latestListedAt)) {
        entry.latestListedAt = listedAt;
      }
      if (p.twitter && !entry.twitter) entry.twitter = p.twitter;
      entry.audits = Math.max(entry.audits, parseAudits(p.audits));
      for (const chain of p.chains ?? []) {
        if (!entry.chains.includes(chain)) entry.chains.push(chain);
      }
      entry.protocolCount++;
    }
  }

  const domains = [...byDomain.values()].sort((a, b) => b.maxTvl - a.maxTvl);
  await writeJson(domainsFile, domains);

  const now = Math.floor(Date.now() / 1000);
  const fresh90 = domains.filter((d) => d.latestListedAt && now - d.latestListedAt < 90 * 86400).length;
  const fresh365 = domains.filter((d) => d.latestListedAt && now - d.latestListedAt < 365 * 86400).length;
  const stats = {
    protocols: trimmed.length,
    protocolsWithUrl: withUrl,
    skippedUrls: skipped,
    uniqueDomains: domains.length,
    domainsListedWithin90Days: fresh90,
    domainsListedWithin365Days: fresh365,
    generatedAt: new Date().toISOString(),
  };
  await writeJson(path.join(DATA_DIR, "seed-stats.json"), stats);
  console.log(JSON.stringify(stats, null, 2));
}

main().catch((error) => {
  console.error("[seeds] failed:", error);
  process.exitCode = 1;
});

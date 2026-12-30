/**
 * Scan stage: for every seeded domain, fetch /.well-known/security.txt,
 * the homepage, and candidate on-site security/bounty pages; store raw
 * evidence per domain in data/scan-results.jsonl (resumable).
 */
import path from "node:path";
import {
  appendJsonl,
  baseDomain,
  BROWSER_UA,
  DATA_DIR,
  ensureDirs,
  htmlToText,
  normalizeHost,
  mapPool,
  readJson,
  readJsonl,
  sleep,
  uriTitle,
} from "./lib.ts";
import { cleanEmail, isOwnUrl, PLATFORMS, platformFromUrl } from "./classify.ts";
import type { DomainEntry, PageFinding, ScanResult, SecurityTxtInfo } from "./types.ts";

const CONCURRENCY = Number(process.env.SCAN_CONCURRENCY ?? 40);
const LIMIT = Number(process.env.SCAN_LIMIT ?? 0);
const ONLY = (process.env.SCAN_ONLY ?? "")
  .split(",")
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);

const BOUNTY_RE = /\b(bug\s*bount(?:y|ies)|bount(?:y|ies))\b/gi;
const REWARD_RE = /\b(reward(?:s|ed)?|payouts?|prizes?|compensation|paid|payment|bount(?:y|ies))\b/gi;
const STRICT_RE = /\b(bug\s*bounty|bounty\s*program|vulnerability\s*(?:reward|disclosure|report)|responsible\s*disclosure|white[\s_-]?hat|security\.txt|bug\s*bount(?:y|ies))\b/i;
const AMOUNT_RE =
  /(?:up\s+to\s+)?(?:\$\s?\d[\d,]*(?:\.\d+)?\s?(?:k|m|million|thousand)?\b|\b\d[\d,]*(?:\.\d+)?\s?(?:USD|USDC|USDT|DAI)\b|\b(?:USD|USDC|USDT|DAI)\s?\d[\d,]*(?:\.\d+)?\b)/gi;
const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;

const HOME_LINK_RE =
  /(bug[\s_-]?bounty|bount(?:y|ies)|vulnerab|(?:responsible|vulnerability|security|coordinated|white[\s_-]?hat)[\s_-]?disclos(?:ure|e)?|white[\s_-]?hat|security\.txt|securit(?:y|ies))/i;
const HIGH_PRIORITY_RE =
  /(bug[\s_-]?bounty|bount(?:y|ies)|vulnerab|disclos|white[\s_-]?hat|security\.txt|hall[\s_-]?of[\s_-]?fame)/i;
const ASSET_EXT_RE = /\.(?:pdf|zip|rar|7z|png|jpe?g|svg|webp|gif|ico|avif|mp4|webm|mp3|css|js|json|xml|woff2?|ttf|eot)$/i;
const PROBE_PATHS = ["/bug-bounty", "/bounty", "/security"];

type HttpResult = {
  ok: boolean;
  status: number | null;
  finalUrl: string;
  contentType: string;
  body: string;
  error?: string;
};

async function readLimited(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    chunks.push(value);
    total += value.byteLength;
    if (total >= maxBytes) {
      await reader.cancel().catch(() => {});
      break;
    }
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function httpGet(url: string, timeoutMs: number, maxBytes: number): Promise<HttpResult> {
  try {
    const res = await fetch(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        "user-agent": BROWSER_UA,
        accept: "text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.5",
        "accept-language": "en-US,en;q=0.9",
        "upgrade-insecure-requests": "1",
      },
    });
    const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
    const body = await readLimited(res, maxBytes);
    return { ok: res.status >= 200 && res.status < 300, status: res.status, finalUrl: res.url || url, contentType, body };
  } catch (error) {
    const err = error as Error;
    return {
      ok: false,
      status: null,
      finalUrl: url,
      contentType: "",
      body: "",
      error: err?.name === "TimeoutError" || err?.name === "AbortError" ? "timeout" : String(err?.message ?? err),
    };
  }
}

function parseSecurityTxtFields(body: string): Record<string, string[]> {
  const fields: Record<string, string[]> = {};
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = trimmed.match(/^([A-Za-z][A-Za-z0-9-]*):\s*(.*)$/);
    if (!match) continue;
    const key = match[1]!.toLowerCase();
    (fields[key] ??= []).push(match[2]!.trim());
  }
  return fields;
}

async function fetchSecurityTxt(url: string): Promise<SecurityTxtInfo> {
  let res = await httpGet(url, 6000, 64_000);
  if (res.status === null) res = await httpGet(url, 6000, 64_000); // one retry on network error / timeout
  const notFound: SecurityTxtInfo = { url, found: false, status: res.status, fields: {}, rawExcerpt: "" };
  if (!res.ok || !res.body) return notFound;
  const head = res.body.slice(0, 600).toLowerCase();
  if (head.includes("<html") || head.includes("<body") || head.includes("<script") || head.includes("<!doctype")) {
    return notFound;
  }
  const fields = parseSecurityTxtFields(res.body);
  if (!fields.contact?.length) return notFound;
  return { url: res.finalUrl, found: true, status: res.status, fields, rawExcerpt: res.body.slice(0, 3000) };
}

type Anchor = { url: string; rawHref: string; text: string };

function extractAnchors(html: string, baseUrl: string): Anchor[] {
  const out: Anchor[] = [];
  const re = /<a\b[^>]*?href\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  let count = 0;
  while ((match = re.exec(html)) && count < 3000) {
    count++;
    const rawHref = (match[2] ?? match[3] ?? match[4] ?? "").trim();
    if (!rawHref) continue;
    const text = htmlToText(match[5] ?? "").slice(0, 150);
    const decodedHref = rawHref
      .replace(/&amp;/g, "&")
      .replace(/&#x2F;/gi, "/")
      .replace(/&#47;/g, "/");
    let abs: string;
    try {
      abs = new URL(decodedHref, baseUrl).toString();
    } catch {
      continue;
    }
    out.push({ url: abs, rawHref: decodedHref, text });
  }
  return out;
}

function stripHash(url: string): string {
  try {
    const u = new URL(url);
    u.hash = "";
    return u.toString().replace(/\/$/, "");
  } catch {
    return url;
  }
}

function extractEmailsFromHtml(html: string, anchors: Anchor[]): string[] {
  const set = new Set<string>();
  for (const a of anchors) {
    if (/^mailto:/i.test(a.rawHref) || /^mailto:/i.test(a.url)) {
      const c = cleanEmail(a.rawHref);
      if (c) set.add(c);
    }
  }
  const text = htmlToText(html).slice(0, 300_000);
  for (const m of text.match(EMAIL_RE) ?? []) {
    const c = cleanEmail(m);
    if (c) set.add(c);
  }
  return [...set].slice(0, 10);
}

function extractAmountSnippets(text: string): string[] {
  const seen = new Set<string>();
  const snippets: string[] = [];
  AMOUNT_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = AMOUNT_RE.exec(text)) && snippets.length < 8) {
    const start = Math.max(0, match.index - 70);
    const end = Math.min(text.length, match.index + match[0].length + 70);
    const snippet = text.slice(start, end).replace(/\s+/g, " ").trim();
    const key = snippet.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    snippets.push(snippet);
  }
  return snippets;
}

function analyzePageHtml(
  html: string,
  url: string,
  finalUrl: string,
  status: number,
  foundVia: PageFinding["foundVia"],
  domain: string,
): PageFinding {
  const text = htmlToText(html).slice(0, 400_000);
  const lower = text.toLowerCase();
  const anchors = extractAnchors(html, finalUrl);

  const bountyMentions = (text.match(BOUNTY_RE) ?? []).length;
  const rewardMentions = (text.match(REWARD_RE) ?? []).length;
  const amountSnippets = extractAmountSnippets(text);

  const platformRefs: string[] = [];
  const platformUrls: string[] = [];
  for (const platform of PLATFORMS) {
    if (platform.re.test(lower)) platformRefs.push(platform.name);
  }
  for (const a of anchors) {
    const pf = platformFromUrl(a.url);
    if (pf) {
      if (!platformRefs.includes(pf)) platformRefs.push(pf);
      if (platformUrls.length < 4 && !platformUrls.includes(a.url)) platformUrls.push(a.url);
    }
  }

  const emails = extractEmailsFromHtml(html, anchors);
  const contactLinks: string[] = [];
  const CONTACT_LINK_RE =
    /(discord\.(gg|com)\/invite|discord\.gg\/|t\.me\/|telegram\.me\/|docs\.google\.com\/forms|forms\.gle\/|tally\.so\/|typeform\.com\/|airtable\.com\/s\/|jotform\.)/i;
  for (const a of anchors) {
    if (contactLinks.length >= 3) break;
    if (CONTACT_LINK_RE.test(a.url) && !contactLinks.includes(a.url)) {
      contactLinks.push(a.url);
    }
  }

  const hasForm = /<form\b/i.test(html);
  const hasStrictKeyword = STRICT_RE.test(text);
  const relevant = bountyMentions > 0 || hasStrictKeyword || platformRefs.length > 0;
  // Dollar figures only count as reward evidence on pages that actually talk
  // about bounties or vulnerability disclosure (legal/financial pages excluded).
  const rewardAmountSnippets = relevant ? amountSnippets : [];

  void domain;
  return {
    url,
    finalUrl,
    status,
    title: uriTitle(html),
    textLength: text.length,
    bountyMentions,
    rewardMentions,
    hasStrictKeyword,
    amountSnippets: rewardAmountSnippets,
    platformRefs: [...new Set(platformRefs)],
    platformUrls,
    emails,
    contactLinks,
    hasForm,
    relevant,
    foundVia,
  };
}

async function fetchAndAnalyze(
  url: string,
  foundVia: PageFinding["foundVia"],
  domain: string,
): Promise<PageFinding | null> {
  const res = await httpGet(url, 8000, 350_000);
  if (!res.ok || !res.body) return null;
  const looksHtml = res.contentType.includes("html") || res.contentType.includes("xml") || /<html|<body|<a\b|<script/i.test(res.body.slice(0, 800));
  if (res.contentType && !looksHtml && !res.contentType.includes("text/")) return null;
  const finding = analyzePageHtml(res.body, url, res.finalUrl, res.status ?? 0, foundVia, domain);
  return finding.relevant ? finding : null;
}

type Candidate = { url: string; priority: number; foundVia: PageFinding["foundVia"] };
export type ScanTier = "deep" | "shallow";

async function scanDomain(entry: DomainEntry, tier: ScanTier): Promise<ScanResult> {
  const domain = entry.domain;
  const base = `https://${domain}`;

  const wellKnown = await fetchSecurityTxt(`${base}/.well-known/security.txt`);
  let securityTxt: SecurityTxtInfo | null = wellKnown.found ? wellKnown : null;
  if (!securityTxt && wellKnown.status !== null) {
    // Legacy location: only tried when the host actually answered (skip dead hosts).
    const legacy = await fetchSecurityTxt(`${base}/security.txt`);
    if (legacy.found) securityTxt = legacy;
  }

  if (tier === "shallow" && !securityTxt) {
    return {
      domain,
      name: entry.name,
      scannedAt: new Date().toISOString(),
      shallow: true,
      securityTxt: null,
      homepage: {
        url: `${base}/`,
        finalUrl: `${base}/`,
        status: null,
        title: "",
        links: [],
        platformRefs: [],
        platformUrls: [],
        emails: [],
        error: "skipped-homepage (shallow tier)",
      },
      pages: [],
    };
  }

  let homeRes = await httpGet(`${base}/`, 8000, 350_000);
  if (homeRes.status === null) homeRes = await httpGet(`${base}/`, 8000, 350_000); // one retry on network error / timeout
  let homeBase = base;
  if (homeRes.status === null) {
    const httpRes = await httpGet(`http://${domain}/`, 4000, 250_000);
    if (httpRes.status !== null) {
      homeRes = httpRes;
      homeBase = `http://${domain}`;
    }
  }

  const homePlatformRefs: string[] = [];
  const homePlatformUrls: string[] = [];
  const homeEmails: string[] = [];
  const candidates: Candidate[] = [];

  if (homeRes.ok && homeRes.body) {
    const html = homeRes.body;
    const anchors = extractAnchors(html, homeRes.finalUrl);
    homeEmails.push(...extractEmailsFromHtml(html, anchors));
    let homeHost = domain;
    try {
      homeHost = normalizeHost(new URL(homeRes.finalUrl).hostname);
    } catch {
      /* keep default */
    }

    for (const a of anchors) {
      const pf = platformFromUrl(a.url);
      if (pf) {
        if (!homePlatformRefs.includes(pf)) homePlatformRefs.push(pf);
        if (homePlatformUrls.length < 4 && !homePlatformUrls.includes(a.url)) homePlatformUrls.push(a.url);
        continue;
      }
      const hay = `${a.url} ${a.text}`;
      if (!HOME_LINK_RE.test(hay)) continue;
      if (!isOwnUrl(a.url, domain) && baseDomain(homeHost) !== baseDomain(domain)) continue;
      if (!isOwnUrl(a.url, domain)) continue;
      let pathname = "";
      try {
        pathname = new URL(a.url).pathname;
      } catch {
        continue;
      }
      if (ASSET_EXT_RE.test(pathname)) continue;
      if (/security\.txt$/i.test(pathname)) continue;
      const cleaned = stripHash(a.url);
      if (candidates.some((c) => c.url === cleaned)) continue;
      candidates.push({
        url: cleaned,
        priority: HIGH_PRIORITY_RE.test(hay) ? 1 : 2,
        foundVia: "homepage-link",
      });
    }
  }

  // security.txt policy URLs (fetch only non-platform ones)
  if (securityTxt) {
    for (const raw of [...(securityTxt.fields.policy ?? []), ...(securityTxt.fields.acknowledgments ?? [])]) {
      if (!/^https?:\/\//i.test(raw)) continue;
      if (platformFromUrl(raw)) continue;
      const cleaned = stripHash(raw);
      if (candidates.some((c) => c.url === cleaned)) continue;
      if (securityTxt.fields.policy?.includes(raw)) {
        candidates.unshift({ url: cleaned, priority: 0, foundVia: "securitytxt-policy" });
      }
    }
  }

  candidates.sort((a, b) => a.priority - b.priority);
  const selected = candidates.slice(0, 4);

  const pageResults = await Promise.all(
    selected.map((candidate) => fetchAndAnalyze(candidate.url, candidate.foundVia, domain)),
  );
  const pages: PageFinding[] = [];
  for (const finding of pageResults) {
    if (!finding) continue;
    if (pages.some((p) => stripHash(p.finalUrl) === stripHash(finding.finalUrl))) continue;
    pages.push(finding);
  }

  // Fallback: probe common direct paths when nothing was discovered and the host is alive.
  if (!securityTxt && pages.length === 0 && homeRes.status !== null) {
    const probeResults = await Promise.all(
      PROBE_PATHS.map((p) => fetchAndAnalyze(`${homeBase}${p}`, "probe", domain)),
    );
    for (const finding of probeResults) {
      if (finding && !pages.some((p) => stripHash(p.finalUrl) === stripHash(finding.finalUrl))) {
        pages.push(finding);
      }
    }
  }

  const relevantLinks = selected.map((c) => ({ url: c.url, text: c.foundVia }));

  return {
    domain,
    name: entry.name,
    scannedAt: new Date().toISOString(),
    securityTxt,
    homepage: {
      url: `${base}/`,
      finalUrl: homeRes.finalUrl,
      status: homeRes.status,
      title: homeRes.ok ? uriTitle(homeRes.body) : "",
      links: relevantLinks,
      platformRefs: [...new Set(homePlatformRefs)],
      platformUrls: homePlatformUrls,
      emails: [...new Set(homeEmails)].slice(0, 10),
      error: homeRes.error,
    },
    pages,
  };
}

async function main(): Promise<void> {
  await ensureDirs();
  const domainsFile = path.join(DATA_DIR, "domains.json");
  const resultsFile = path.join(DATA_DIR, "scan-results.jsonl");

  const domains = await readJson<DomainEntry[]>(domainsFile, []);
  if (domains.length === 0) throw new Error("data/domains.json missing; run `node src/seeds.ts` first");

  const existing = await readJsonl<ScanResult>(resultsFile);
  const done = new Set(existing.map((r) => r.domain));

  const nowSec = Math.floor(Date.now() / 1000);
  const SCAN_ALL = process.env.SCAN_ALL === "1";
  const rankIndex = new Map(domains.map((d, i) => [d.domain, i]));

  // Tiering keeps the run inside a slow-egress budget: deep scan for fresh,
  // large, or audited protocols; security.txt-only for the mid tier; skip the
  // low-TVL long tail in this pass.
  const plan: Array<{ entry: DomainEntry; tier: ScanTier }> = [];
  const skippedTier: string[] = [];
  for (const entry of domains) {
    if (done.has(entry.domain)) continue;
    if (ONLY.length > 0 && !ONLY.includes(entry.domain)) continue;
    const rank = rankIndex.get(entry.domain) ?? Infinity;
    const freshDays = entry.latestListedAt ? (nowSec - entry.latestListedAt) / 86400 : Infinity;
    let tier: ScanTier | "skip";
    if (SCAN_ALL || ONLY.length > 0) tier = "deep";
    else if (rank < 250 || freshDays <= 120 || (entry.audits > 0 && entry.maxTvl >= 1_000_000)) tier = "deep";
    else if (entry.maxTvl >= 10_000) tier = "shallow";
    else tier = "skip";
    if (tier === "skip") skippedTier.push(entry.domain);
    else plan.push({ entry, tier });
  }
  if (LIMIT > 0) plan.splice(LIMIT);

  const deepCount = plan.filter((p) => p.tier === "deep").length;
  console.log(
    `[scan] total=${domains.length} already=${done.size} deep=${deepCount} shallow=${plan.length - deepCount} skipped(low-tvl)=${skippedTier.length} concurrency=${CONCURRENCY}`,
  );

  let queue = plan;

  const startedAt = Date.now();
  let completed = 0;
  let withSecTxt = 0;
  let withRelevantPages = 0;

  await mapPool(queue, CONCURRENCY, async ({ entry, tier }) => {
    try {
      const result = await scanDomain(entry, tier);
      await appendJsonl(resultsFile, result);
      if (result.securityTxt?.found) withSecTxt++;
      if (result.pages.length > 0) withRelevantPages++;
    } catch (error) {
      const fallback: ScanResult = {
        domain: entry.domain,
        name: entry.name,
        scannedAt: new Date().toISOString(),
        securityTxt: null,
        homepage: {
          url: `https://${entry.domain}/`,
          finalUrl: `https://${entry.domain}/`,
          status: null,
          title: "",
          links: [],
          platformRefs: [],
          platformUrls: [],
          emails: [],
          error: String((error as Error)?.message ?? error),
        },
        pages: [],
      };
      await appendJsonl(resultsFile, fallback);
    }
    completed++;
    if (completed % 50 === 0 || completed === queue.length) {
      const elapsed = Math.round((Date.now() - startedAt) / 1000);
      console.log(
        `[scan] ${completed}/${queue.length} done | security.txt=${withSecTxt} relevantPages=${withRelevantPages} | ${elapsed}s`,
      );
    }
    if (completed % 25 === 0) await sleep(50);
  });

  console.log("[scan] finished");
}

main().catch((error) => {
  console.error("[scan] failed:", error);
  process.exitCode = 1;
});

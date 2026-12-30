/**
 * Report stage: classify every scan result, score it for "worth hunting now,
 * low competition", merge directory context, and write CSV / JSON / Markdown.
 */
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { analyzeScan, scoreCandidate, type Analysis } from "./classify.ts";
import { baseDomain, DATA_DIR, ensureDirs, normalizeHost, readJson, readJsonl, REPORT_DIR, writeJson } from "./lib.ts";
import type { DomainEntry, FyiProgram, ScanResult } from "./types.ts";

type FyiRef = {
  slug: string;
  rewardMaxUsd: number | null;
  officialUrl: string | null;
  launched: string | null;
  kind: string;
};

type CandidateRow = {
  rank: number;
  score: number;
  name: string;
  domain: string;
  classification: string;
  paySignal: string;
  tvlUsd: number | null;
  category: string;
  listedAt: string | null;
  freshnessDays: number | null;
  audits: number;
  hasSecurityTxt: boolean;
  securityTxtUrl: string | null;
  securityTxtContacts: string[];
  emails: string[];
  contactLinks: string[];
  evidenceUrls: string[];
  amountSnippets: string[];
  platformNames: string[];
  platformUrls: string[];
  twitter: string | null;
  reasons: string[];
  fyi: FyiRef | null;
};

type FyiRow = {
  name: string;
  domain: string;
  kind: string;
  rewardMinUsd: number | null;
  rewardMaxUsd: number | null;
  currency: string;
  safeHarbour: string;
  launched: string | null;
  trackedSince: string | null;
  targetsInScope: number | null;
  assetTypes: string;
  reportMethod: string;
  reportAddress: string;
  securityTxtUrl: string;
  publicDisclosure: string;
  topTargets: string;
  officialUrl: string;
  fyiPage: string;
  onDefiLlama: boolean;
  summary: string;
};

type FyiDetailFile = {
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

function fmtUsd(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "";
  if (value >= 1e9) return `$${(value / 1e9).toFixed(2)}B`;
  if (value >= 1e6) return `$${(value / 1e6).toFixed(1)}M`;
  if (value >= 1e3) return `$${(value / 1e3).toFixed(1)}K`;
  return `$${Math.round(value)}`;
}

function isoDateFromUnix(seconds: number | null | undefined): string | null {
  if (!seconds) return null;
  return new Date(seconds * 1000).toISOString().slice(0, 10);
}

function mdCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
}

function truncate(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function csvEscape(value: unknown): string {
  const s = value === null || value === undefined ? "" : Array.isArray(value) ? value.join(" ; ") : String(value);
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function toCsv(header: string[], rows: Array<Record<string, unknown>>): string {
  const lines = [header.join(",")];
  for (const row of rows) {
    lines.push(header.map((key) => csvEscape(row[key])).join(","));
  }
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}

function payLabel(a: Analysis): string {
  if (a.amountSnippets.length > 0) return "amounts";
  if (a.onSiteBountyPage) return "bounty-page";
  if (a.hasStrictSelfPage) return "disclosure-page";
  if (a.hasSecurityTxt) return "security-txt";
  return "none";
}

const PAY_ORDER: Record<string, number> = { amounts: 4, "bounty-page": 3, "security-txt": 2, "disclosure-page": 1, none: 0 };

const SECURITY_EMAIL_RE = /(security|sec@|bugs?@|bounty|vuln|psirt|disclosure|report|whitehat|hack|audit)/i;

function pickContact(row: CandidateRow): string {
  const secEmail = row.emails.find((e) => SECURITY_EMAIL_RE.test(e));
  if (secEmail) return secEmail;
  if (row.emails[0]) return row.emails[0];
  if (row.contactLinks[0]) return truncate(row.contactLinks[0], 48);
  if (row.securityTxtContacts[0]) return truncate(row.securityTxtContacts[0], 48);
  return "-";
}

const WEB3_RE =
  /\b(web3|web\s?3|crypto|ethereum|solana|bitcoin|blockchain|defi|dex|nft|wallet|swap|staking|stake|bridge|dao|rollup|zk|zero[- ]knowledge|oracle|validator|smart[- ]?contract|stablecoin|usdc|usdt|yield|lending|borrow|vault|perpetual|perp|amm|liquidity|restaking|restake|relayer|mev|erc-?\d+|evm|cosmos|polkadot|sui|aptos|tron|arbitrum|optimism|polygon|avalanche|hyperliquid|monad|berachain|linea|scroll|zksync|starknet|celestia|eigenlayer|chainlink|uniswap|aave|makerdao|curve|compound|opensea|metamask|coinbase|binance|kraken|okx|bybit|kucoin|bitfinex|gemini|ledger|trezor|gnosis|dapp|onchain|on-chain|sequencer|airdrop|liquid\s?staking|interoperab)\b/i;

function isWeb3Fyi(p: FyiProgram, dlDomains: Set<string>, dlBaseDomains: Set<string>): boolean {
  const domain = normalizeHost(p.domain || "");
  if (domain && (dlDomains.has(domain) || dlBaseDomains.has(baseDomain(domain)))) return true;
  if ((p.targets_by_type?.contract ?? 0) > 0) return true;
  return WEB3_RE.test(`${p.name} ${p.domain ?? ""} ${p.official_url ?? ""}`);
}

async function main(): Promise<void> {
  await ensureDirs();
  const nowMs = Date.now();

  const domains = await readJson<DomainEntry[]>(path.join(DATA_DIR, "domains.json"), []);
  const scans = await readJsonl<ScanResult>(path.join(DATA_DIR, "scan-results.jsonl"));
  const fyiPrograms = await readJson<FyiProgram[]>(path.join(DATA_DIR, "fyi-programs.json"), []);
  const seedStats = await readJson<Record<string, unknown>>(path.join(DATA_DIR, "seed-stats.json"), {});

  if (domains.length === 0) throw new Error("data/domains.json missing; run seeds first");
  if (scans.length === 0) throw new Error("data/scan-results.jsonl missing; run scan first");

  const domainMeta = new Map(domains.map((d) => [d.domain, d]));
  const dlDomains = new Set(domains.map((d) => d.domain));
  const dlBaseDomains = new Set(domains.map((d) => baseDomain(d.domain)));

  // directory index (best program per domain)
  const fyiIndex = new Map<string, FyiProgram>();
  const fyiScore = (p: FyiProgram): number => (p.kind === "bounty" ? 1e12 : 0) + (p.reward_max_usd ?? 0);
  for (const p of fyiPrograms) {
    const keys = new Set<string>();
    const domain = normalizeHost(p.domain ?? "");
    if (domain) {
      keys.add(domain);
      keys.add(baseDomain(domain));
    }
    for (const key of keys) {
      const existing = fyiIndex.get(key);
      if (!existing || fyiScore(p) > fyiScore(existing)) fyiIndex.set(key, p);
    }
  }

  const counts = {
    scanned: scans.length,
    deepScanned: scans.filter((r) => r.shallow !== true).length,
    shallowScanned: scans.filter((r) => r.shallow === true).length,
    homepageOk: 0,
    homepageFailed: 0,
    securityTxtFound: 0,
    domainsWithRelevantPages: 0,
    self: 0,
    hybrid: 0,
    platform: 0,
    none: 0,
  };

  const rows: CandidateRow[] = [];

  for (const scan of scans) {
    if (scan.homepage.status !== null && !scan.shallow) counts.homepageOk++;
    if (scan.homepage.status === null && !scan.shallow) counts.homepageFailed++;
    if (scan.securityTxt?.found) counts.securityTxtFound++;
    if (scan.pages.length > 0) counts.domainsWithRelevantPages++;

    const analysis = analyzeScan(scan);
    counts[analysis.classification]++;

    if (analysis.classification !== "self" && analysis.classification !== "hybrid") continue;

    const meta = domainMeta.get(scan.domain);
    const scored = scoreCandidate(
      {
        ...analysis,
        maxTvl: meta?.maxTvl ?? 0,
        latestListedAt: meta?.latestListedAt ?? null,
        audits: meta?.audits ?? 0,
        category: meta?.category ?? "",
      },
      nowMs,
    );

    const fyi = fyiIndex.get(scan.domain) ?? fyiIndex.get(baseDomain(scan.domain));
    const fyiRef: FyiRef | null = fyi
      ? {
          slug: fyi.slug,
          rewardMaxUsd: fyi.reward_max_usd ?? null,
          officialUrl: fyi.official_url ?? null,
          launched: fyi.launched ?? null,
          kind: fyi.kind,
        }
      : null;

    rows.push({
      rank: 0,
      score: scored.score,
      name: scan.name,
      domain: scan.domain,
      classification: analysis.classification,
      paySignal: payLabel(analysis),
      tvlUsd: meta && meta.maxTvl > 0 ? Math.round(meta.maxTvl) : null,
      category: meta?.category ?? "",
      listedAt: isoDateFromUnix(meta?.latestListedAt ?? null),
      freshnessDays: scored.freshnessDays,
      audits: meta?.audits ?? 0,
      hasSecurityTxt: analysis.hasSecurityTxt,
      securityTxtUrl: analysis.securityTxtUrl,
      securityTxtContacts: analysis.securityTxtContacts,
      emails: analysis.emails,
      contactLinks: analysis.contactLinks,
      evidenceUrls: analysis.evidenceUrls,
      amountSnippets: analysis.amountSnippets,
      platformNames: analysis.platformNames,
      platformUrls: analysis.platformUrls,
      twitter: meta?.twitter ?? null,
      reasons: scored.reasons,
      fyi: fyiRef,
    });
  }

  rows.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (PAY_ORDER[b.paySignal]! !== PAY_ORDER[a.paySignal]!) return PAY_ORDER[b.paySignal]! - PAY_ORDER[a.paySignal]!;
    return (b.tvlUsd ?? 0) - (a.tvlUsd ?? 0);
  });
  rows.forEach((row, i) => {
    row.rank = i + 1;
  });

  // ---- directory cross-check: self-hosted web3 programs on bugbounty.fyi ----
  const fyiDetails = await readJson<FyiDetailFile[]>(path.join(DATA_DIR, "fyi-details.json"), []);
  let fyiRows: FyiRow[];
  if (fyiDetails.length > 0) {
    fyiRows = fyiDetails
      .filter((d) => d.kind === "bounty" || d.kind === "may_pay")
      .map((d) => {
        const domain = normalizeHost(d.domain ?? "");
        return {
          name: d.name,
          domain: d.domain ?? "",
          kind: d.kind,
          rewardMinUsd: d.rewardMinUsd,
          rewardMaxUsd: d.rewardMaxUsd,
          currency: d.currency ?? "",
          safeHarbour: d.safeHarbour ?? "",
          launched: d.launched,
          trackedSince: d.trackedSince,
          targetsInScope: d.targetsInScope,
          assetTypes: "",
          reportMethod: d.howToReport?.method ?? "",
          reportAddress: d.howToReport?.address ?? "",
          securityTxtUrl: d.securityTxtUrl ?? "",
          publicDisclosure: d.publicDisclosure ?? "",
          topTargets: d.topTargets.join(" ; "),
          officialUrl: d.officialUrl,
          fyiPage: d.fyiPage,
          onDefiLlama: Boolean(domain) && (dlDomains.has(domain) || dlBaseDomains.has(baseDomain(domain))),
          summary: d.summary,
        };
      });
  } else {
    fyiRows = fyiPrograms
      .filter((p) => p.status !== "closed" && isWeb3Fyi(p, dlDomains, dlBaseDomains))
      .map((p) => ({
        name: p.name,
        domain: p.domain ?? "",
        kind: p.kind,
        rewardMinUsd: p.reward_min ?? null,
        rewardMaxUsd: p.reward_max_usd ?? null,
        currency: p.currency ?? "",
        safeHarbour: p.safe_harbour ?? "",
        launched: p.launched ?? null,
        trackedSince: null,
        targetsInScope: p.targets_in_scope ?? null,
        assetTypes: Object.entries(p.targets_by_type ?? {})
          .map(([k, v]) => `${k}:${v}`)
          .join(" "),
        reportMethod: "",
        reportAddress: "",
        securityTxtUrl: "",
        publicDisclosure: "",
        topTargets: "",
        officialUrl: p.official_url ?? "",
        fyiPage: p.page ?? "",
        onDefiLlama: dlDomains.has(normalizeHost(p.domain ?? "")) || dlBaseDomains.has(baseDomain(normalizeHost(p.domain ?? ""))),
        summary: "",
      }));
  }
  fyiRows.sort((a, b) => (b.rewardMaxUsd ?? 0) - (a.rewardMaxUsd ?? 0));

  const fyiBountyRows = fyiRows.filter((r) => r.kind === "bounty");
  const fyiMayPayRows = fyiRows.filter((r) => r.kind === "may_pay");

  // ---- write outputs ----
  const header = [
    "rank", "score", "name", "domain", "classification", "paySignal", "tvlUsd", "category", "listedAt",
    "freshnessDays", "audits", "hasSecurityTxt", "securityTxtUrl", "securityTxtContacts", "emails",
    "contactLinks", "evidenceUrls", "amountSnippets", "platformNames", "platformUrls", "twitter", "reasons",
    "fyiRewardMaxUsd", "fyiOfficialUrl",
  ];
  const csvRows = rows.map((r) => ({
    ...r,
    fyiRewardMaxUsd: r.fyi?.rewardMaxUsd ?? null,
    fyiOfficialUrl: r.fyi?.officialUrl ?? null,
  }));
  await writeFile(path.join(REPORT_DIR, "candidates.csv"), toCsv(header, csvRows as unknown as Array<Record<string, unknown>>), "utf8");
  await writeJson(path.join(REPORT_DIR, "candidates.json"), rows);

  const fyiHeader = [
    "name", "domain", "kind", "rewardMinUsd", "rewardMaxUsd", "currency", "safeHarbour", "launched",
    "trackedSince", "targetsInScope", "assetTypes", "reportMethod", "reportAddress", "securityTxtUrl",
    "publicDisclosure", "topTargets", "officialUrl", "fyiPage", "onDefiLlama", "summary",
  ];
  await writeFile(
    path.join(REPORT_DIR, "fyi-web3-selfhosted.csv"),
    toCsv(fyiHeader, fyiRows as unknown as Array<Record<string, unknown>>),
    "utf8",
  );

  const stats = {
    generatedAt: new Date().toISOString(),
    seeds: seedStats,
    scan: counts,
    candidates: {
      total: rows.length,
      self: rows.filter((r) => r.classification === "self").length,
      hybrid: rows.filter((r) => r.classification === "hybrid").length,
      withAmounts: rows.filter((r) => r.paySignal === "amounts").length,
      withBountyPage: rows.filter((r) => r.paySignal === "bounty-page").length,
      securityTxtOnly: rows.filter((r) => r.paySignal === "security-txt").length,
      disclosureOnly: rows.filter((r) => r.paySignal === "disclosure-page").length,
    },
    fyi: {
      totalProgramsStored: fyiPrograms.length,
      web3SelfHosted: fyiRows.length,
      web3SelfHostedBounty: fyiBountyRows.length,
      web3SelfHostedMayPay: fyiMayPayRows.length,
    },
  };
  await writeJson(path.join(REPORT_DIR, "stats.json"), stats);

  // ---- markdown report ----
  const topN = 40;
  const md: string[] = [];
  md.push("# Self-hosted Web3 bug bounty discovery report");
  md.push("");
  md.push(`Generated: ${new Date().toISOString()}`);
  md.push("");
  md.push("## Summary");
  md.push("");
  md.push(`- DefiLlama protocols seeded: **${seedStats.protocols ?? "?"}** -> unique website domains: **${domains.length}**`);
  md.push(
    `- Scanned: **${counts.scanned}** (deep: ${counts.deepScanned}, security.txt-only: ${counts.shallowScanned})`,
  );
  md.push(`- security.txt files found: **${counts.securityTxtFound}**`);
  md.push(`- Domains with relevant on-site security/bounty pages: **${counts.domainsWithRelevantPages}**`);
  md.push(`- Classification: self-hosted **${counts.self}**, hybrid **${counts.hybrid}**, platform-only **${counts.platform}**, none **${counts.none}**`);
  md.push(
    `- Candidates ranked below (self-hosted or hybrid): **${rows.length}** (amounts: ${stats.candidates.withAmounts}, bounty page: ${stats.candidates.withBountyPage}, security.txt only: ${stats.candidates.securityTxtOnly}, disclosure page only: ${stats.candidates.disclosureOnly})`,
  );
  md.push(
    `- Directory cross-check: bugbounty.fyi self-hosted Web3 programs -> **${fyiBountyRows.length}** paying (+${fyiMayPayRows.length} may-pay)`,
  );
  md.push("");
  md.push("## Top candidates (self-hosted / hybrid)");
  md.push("");
  md.push("| # | Score | Project | Domain | Type | Pay signal | TVL | Listed | Contact | Evidence |");
  md.push("|---|---|---|---|---|---|---|---|---|---|");
  for (const row of rows.slice(0, topN)) {
    const contact = pickContact(row);
    const evidenceUrl = row.evidenceUrls[0] ?? row.securityTxtUrl ?? row.fyi?.officialUrl ?? "";
    const evidence = evidenceUrl ? `[link](${evidenceUrl})` : "-";
    const listed = row.listedAt ?? "-";
    const tvl = row.tvlUsd ? fmtUsd(row.tvlUsd) : "-";
    md.push(
      `| ${row.rank} | ${row.score} | ${mdCell(row.name)} | ${row.domain} | ${row.classification} | ${row.paySignal} | ${tvl} | ${listed} | ${mdCell(contact)} | ${mdCell(evidence)} |`,
    );
  }
  md.push("");
  md.push("## Fresh and self-hosted (listed in the last 180 days)");
  md.push("");
  const fresh = rows.filter((r) => r.freshnessDays !== null && r.freshnessDays <= 180).slice(0, 20);
  if (fresh.length === 0) md.push("_No fresh candidates in this pass._");
  else {
    md.push("| # | Score | Project | Domain | Type | Pay signal | Listed | Contact | Evidence |");
    md.push("|---|---|---|---|---|---|---|---|---|");
    for (const row of fresh) {
      const contact = pickContact(row);
      const evidenceUrl = row.evidenceUrls[0] ?? row.securityTxtUrl ?? "";
      md.push(
        `| ${row.rank} | ${row.score} | ${mdCell(row.name)} | ${row.domain} | ${row.classification} | ${row.paySignal} | ${row.listedAt ?? "-"} | ${mdCell(contact)} | ${evidenceUrl ? `[link](${evidenceUrl})` : "-"} |`,
      );
    }
  }
  md.push("");
  md.push("## Already indexed on bugbounty.fyi (self-hosted Web3, paying)");
  md.push("");
  md.push("| # | Program | Domain | Max reward | Report via | Tracked since | On DefiLlama | Policy page |");
  md.push("|---|---|---|---|---|---|---|---|");
  for (const [i, row] of fyiBountyRows.slice(0, 40).entries()) {
    const via = [row.reportMethod, row.reportAddress].filter(Boolean).join(": ") || (row.securityTxtUrl ? "security.txt" : "-");
    md.push(
      `| ${i + 1} | ${mdCell(row.name)} | ${row.domain || "-"} | ${fmtUsd(row.rewardMaxUsd) || "-"} | ${mdCell(via)} | ${row.trackedSince ?? row.launched ?? "-"} | ${row.onDefiLlama ? "yes" : "no"} | ${row.officialUrl ? `[policy](${row.officialUrl})` : "-"} |`,
    );
  }
  md.push("");
  md.push("## Method");
  md.push("");
  md.push("1. Seed websites from DefiLlama `api.llama.fi/protocols`, deduplicated by hostname.");
  md.push("2. Per domain: fetch `/.well-known/security.txt` (and legacy `/security.txt`), the homepage, and on-site pages linked with security / bounty / disclosure / whitehat wording; fallback probes for `/bug-bounty`, `/bounty`, `/security`.");
  md.push("3. Classify as self-hosted (own email / form / chat / security.txt contact), hybrid (own direct channel plus a bug bounty platform link), platform-only, or none. Pages that only redirect visitors to a platform are not counted as self-hosted.");
  md.push("4. Score candidates: direct self-hosted channel, explicit reward amounts on the project's own page, freshness on DefiLlama, mid-size TVL, audit count.");
  md.push("5. Cross-check the same domains against the bugbounty.fyi directory for already-known self-hosted Web3 programs with published reward tables.");
  md.push("");
  md.push("## Caveats");
  md.push("");
  md.push("- Everything here is passive discovery of public web pages; no target was probed beyond fetching its public site.");
  md.push("- A finding is only a lead: verify the current policy, scope and reward terms on the linked evidence page before researching.");
  md.push("- Signal extraction is regex based: reward amounts may include unrelated prices or figures; classification should be confirmed by a quick look at the evidence link.");
  md.push("- Many sites are client-side rendered or block bots, so coverage is best-effort; domains with TVL below $10k that are old and unaudited were skipped in this pass.");
  md.push("");

  await writeFile(path.join(REPORT_DIR, "report.md"), md.join("\n"), "utf8");

  console.log(JSON.stringify(stats, null, 2));
  console.log(`[report] wrote ${rows.length} candidates, ${fyiRows.length} fyi web3 rows`);
}

main().catch((error) => {
  console.error("[report] failed:", error);
  process.exitCode = 1;
});

/**
 * Site data stage: turn report/candidates.json + data/fyi-details.json +
 * report/stats.json into site/data.js for the static dashboard.
 */
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { baseDomain, DATA_DIR, ensureDirs, normalizeHost, readJson, REPORT_DIR, ROOT_DIR } from "./lib.ts";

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
  fyi: { slug: string; rewardMaxUsd: number | null; officialUrl: string | null; launched: string | null; kind: string } | null;
};

type FyiDetail = {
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

type StatsFile = {
  generatedAt?: string;
  seeds?: { protocols?: number; uniqueDomains?: number };
  scan?: {
    scanned?: number;
    homepageOk?: number;
    homepageFailed?: number;
    securityTxtFound?: number;
    domainsWithRelevantPages?: number;
    self?: number;
    hybrid?: number;
    platform?: number;
    none?: number;
  };
  candidates?: { total?: number; withAmounts?: number; withBountyPage?: number; securityTxtOnly?: number; disclosureOnly?: number };
  fyi?: { totalProgramsStored?: number; web3SelfHosted?: number; web3SelfHostedBounty?: number; web3SelfHostedMayPay?: number };
};

async function main(): Promise<void> {
  await ensureDirs();
  const stats = await readJson<StatsFile>(path.join(REPORT_DIR, "stats.json"), {});
  const candidates = await readJson<CandidateRow[]>(path.join(REPORT_DIR, "candidates.json"), []);
  const details = await readJson<FyiDetail[]>(path.join(DATA_DIR, "fyi-details.json"), []);
  const domains = await readJson<Array<{ domain: string }>>(path.join(DATA_DIR, "domains.json"), []);

  if (candidates.length === 0) throw new Error("report/candidates.json missing; run report first");

  const byDomain = new Map(candidates.map((c) => [c.domain, c]));

  // One character per seeded domain (in DefiLlama TVL order):
  // 0 = nothing found, 1 = self-hosted candidate, 2 = hybrid candidate.
  let field = "";
  for (const entry of domains) {
    const c = byDomain.get(entry.domain);
    field += c ? (c.classification === "hybrid" ? "2" : "1") : "0";
  }

  const fresh120 = candidates.filter((c) => c.freshnessDays !== null && c.freshnessDays <= 120).length;

  const siteCandidates = candidates.map((c) => ({
    r: c.rank,
    s: c.score,
    n: c.name,
    d: c.domain,
    c: c.classification,
    p: c.paySignal,
    t: c.tvlUsd,
    cat: c.category,
    l: c.listedAt,
    f: c.freshnessDays,
    a: c.audits,
    sec: c.hasSecurityTxt,
    secUrl: c.securityTxtUrl,
    secContacts: c.securityTxtContacts,
    em: c.emails,
    links: c.contactLinks,
    ev: c.evidenceUrls,
    am: c.amountSnippets,
    pl: c.platformNames,
    plUrls: c.platformUrls,
    tw: c.twitter,
    why: c.reasons,
    fr: c.fyi?.rewardMaxUsd ?? null,
    fu: c.fyi?.officialUrl ?? null,
    fl: c.fyi?.launched ?? null,
  }));

  const dlDomains = new Set(domains.map((d) => d.domain));
  const dlBase = new Set(domains.map((d) => baseDomain(d.domain)));

  const directory = details
    .filter((d) => d.kind === "bounty" || d.kind === "may_pay")
    .map((d) => {
      const host = normalizeHost(d.domain ?? "");
      return {
        n: d.name,
        d: d.domain ?? "",
        k: d.kind,
        rmax: d.rewardMaxUsd,
        rmin: d.rewardMinUsd,
        cur: d.currency,
        sh: d.safeHarbour,
        ln: d.launched,
        ts: d.trackedSince,
        tgt: d.targetsInScope,
        rm: d.howToReport?.method ?? "",
        ra: d.howToReport?.address ?? "",
        ri: d.howToReport?.instruction ?? "",
        st: d.securityTxtUrl ?? "",
        pd: d.publicDisclosure ?? "",
        tt: d.topTargets,
        ou: d.officialUrl ?? "",
        fp: d.fyiPage ?? "",
        dl: Boolean(host) && (dlDomains.has(host) || dlBase.has(baseDomain(host))),
        sm: d.summary ?? "",
        q: d.web3Queries,
      };
    })
    .sort((a, b) => (b.rmax ?? 0) - (a.rmax ?? 0));

  const data = {
    generatedAt: stats.generatedAt ?? new Date().toISOString(),
    stats: {
      protocols: stats.seeds?.protocols ?? 0,
      domains: domains.length || (stats.seeds?.uniqueDomains ?? 0),
      scanned: stats.scan?.scanned ?? 0,
      homepageOk: stats.scan?.homepageOk ?? 0,
      secTxt: stats.scan?.securityTxtFound ?? 0,
      relevantPages: stats.scan?.domainsWithRelevantPages ?? 0,
      self: stats.scan?.self ?? 0,
      hybrid: stats.scan?.hybrid ?? 0,
      platformOnly: stats.scan?.platform ?? 0,
      none: stats.scan?.none ?? 0,
      candidates: candidates.length,
      withAmounts: stats.candidates?.withAmounts ?? 0,
      withBountyPage: stats.candidates?.withBountyPage ?? 0,
      securityTxtOnly: stats.candidates?.securityTxtOnly ?? 0,
      disclosureOnly: stats.candidates?.disclosureOnly ?? 0,
      fresh120,
      fyiTotal: stats.fyi?.web3SelfHosted ?? directory.length,
      fyiBounty: stats.fyi?.web3SelfHostedBounty ?? 0,
      fyiMayPay: stats.fyi?.web3SelfHostedMayPay ?? 0,
    },
    field,
    candidates: siteCandidates,
    directory,
  };

  const outFile = path.join(ROOT_DIR, "site", "data.js");
  await writeFile(outFile, "window.__SITE_DATA__ = " + JSON.stringify(data) + ";\n", "utf8");
  console.log(
    `[site] wrote ${outFile} (${(JSON.stringify(data).length / 1024).toFixed(0)} KB, ${siteCandidates.length} candidates, ${directory.length} directory rows, field=${field.length})`,
  );
}

main().catch((error) => {
  console.error("[site] failed:", error);
  process.exitCode = 1;
});

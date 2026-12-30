/**
 * Classification helpers: turn raw scan evidence into a self-hosted /
 * hybrid / platform verdict plus extracted contacts and reward signals.
 */
import { baseDomain, normalizeHost } from "./lib.ts";
import type { PageFinding, ScanResult } from "./types.ts";

export const PLATFORMS: { name: string; re: RegExp }[] = [
  { name: "immunefi", re: /immunefi\.com/i },
  { name: "hackerone", re: /hackerone\.com/i },
  { name: "bugcrowd", re: /bugcrowd\.com/i },
  { name: "hackenproof", re: /hackenproof\.com/i },
  { name: "cantina", re: /cantina\.xyz/i },
  { name: "sherlock", re: /sherlock\.xyz/i },
  { name: "code4rena", re: /code4rena\.com/i },
  { name: "codehawks", re: /codehawks/i },
  { name: "hats-finance", re: /hats\.finance/i },
  { name: "yeswehack", re: /yeswehack\.com/i },
  { name: "intigriti", re: /intigriti\.(?:com|me)/i },
  { name: "openbugbounty", re: /openbugbounty\.org/i },
  { name: "huntr", re: /huntr\.(?:com|dev)/i },
  { name: "0din", re: /0din\.ai/i },
  { name: "auditone", re: /auditone\.io/i },
];

export function platformFromUrl(url: string): string | null {
  for (const platform of PLATFORMS) {
    if (platform.re.test(url)) return platform.name;
  }
  return null;
}

export function isOwnUrl(url: string, domain: string): boolean {
  try {
    const host = normalizeHost(new URL(url).hostname);
    if (host === "github.com" || host === "raw.githubusercontent.com") return true;
    return baseDomain(host) === baseDomain(domain);
  } catch {
    return false;
  }
}

const JUNK_EMAIL_DOMAINS = new Set([
  "example.com",
  "example.org",
  "example.net",
  "domain.com",
  "yourdomain.com",
  "email.com",
  "sentry.io",
  "wixpress.com",
  "sentry.wixpress.com",
  "sentry-next.wixpress.com",
  "test.com",
]);

const JUNK_EMAIL_LOCAL = /^(your|name|email|user|username|firstname|lastname)$/i;

export function cleanEmail(raw: string): string | null {
  let email = raw.trim().toLowerCase().replace(/^mailto:/i, "");
  email = email.split("?")[0]?.trim() ?? "";
  if (!email.includes("@")) return null;
  const [local, domain] = email.split("@");
  if (!local || !domain) return null;
  if (!/^[a-z0-9._%+-]+$/.test(local)) return null;
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) return null;
  if (/\.(png|jpe?g|svg|webp|gif|ico|avif)$/i.test(domain)) return null;
  if (JUNK_EMAIL_DOMAINS.has(domain)) return null;
  if (JUNK_EMAIL_LOCAL.test(local)) return null;
  if (/u003[ce]/i.test(local) || /u003[ce]/i.test(domain)) return null;
  if (local.length > 64 || domain.length > 120) return null;
  return email;
}

export type Classification = "self" | "hybrid" | "platform" | "none";

export type Analysis = {
  domain: string;
  name: string;
  classification: Classification;
  hasSecurityTxt: boolean;
  securityTxtUrl: string | null;
  securityTxtFields: Record<string, string[]>;
  securityTxtContacts: string[];
  securityTxtPolicy: string[];
  secSelf: boolean;
  selfChannel: boolean;
  onSiteBountyPage: boolean;
  hasStrictSelfPage: boolean;
  bountyMentions: number;
  rewardMentions: number;
  amountSnippets: string[];
  platformNames: string[];
  platformUrls: string[];
  emails: string[];
  contactLinks: string[];
  evidenceUrls: string[];
};

function unique<T>(items: T[]): T[] {
  return [...new Set(items)];
}

export function analyzeScan(r: ScanResult): Analysis {
  const sec = r.securityTxt;
  const secFields = sec?.fields ?? {};
  const contacts = secFields.contact ?? [];
  const policy = secFields.policy ?? [];
  const website = secFields.website ?? [];

  const platformNames: string[] = [...r.homepage.platformRefs];
  const platformUrls: string[] = [...r.homepage.platformUrls];
  const emails: string[] = [];
  const contactLinks: string[] = [];
  const evidenceUrls: string[] = [];

  for (const e of r.homepage.emails) {
    const c = cleanEmail(e);
    if (c) emails.push(c);
  }

  let secSelf = false;
  for (const raw of [...contacts, ...policy, ...website]) {
    const value = raw.trim();
    if (!value) continue;
    const platform = platformFromUrl(value);
    if (platform) {
      platformNames.push(platform);
      if (/^https?:\/\//i.test(value)) platformUrls.push(value);
      continue;
    }
    if (/^mailto:/i.test(value)) {
      const c = cleanEmail(value);
      if (c) {
        emails.push(c);
        secSelf = true;
      }
      continue;
    }
    if (/^https?:\/\//i.test(value)) {
      if (/discord\.|t\.me\/|telegram\./i.test(value)) {
        contactLinks.push(value);
        secSelf = true;
      } else if (/^https?:\/\//i.test(value)) {
        // A non-platform, non-social URL (own policy page, form, github SECURITY.md...)
        secSelf = true;
        evidenceUrls.push(value);
      }
      continue;
    }
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
      const c = cleanEmail(value);
      if (c) {
        emails.push(c);
        secSelf = true;
      }
    }
  }

  const ownPages: PageFinding[] = r.pages.filter(
    (p) => p.relevant && isOwnUrl(p.finalUrl || p.url, r.domain),
  );

  let onSiteBountyPage = false;
  let hasStrictSelfPage = false;
  let bountyMentions = 0;
  let rewardMentions = 0;
  const amountSnippets: string[] = [];

  for (const page of ownPages) {
    if (page.bountyMentions > 0) bountyMentions += page.bountyMentions;
    if (page.rewardMentions > 0) rewardMentions += page.rewardMentions;
    amountSnippets.push(...page.amountSnippets);
    platformNames.push(...page.platformRefs);
    platformUrls.push(...page.platformUrls);
    emails.push(...page.emails.filter((e) => cleanEmail(e)).map((e) => cleanEmail(e)!));
    contactLinks.push(...page.contactLinks);
    const hasReward = page.bountyMentions > 0 || page.amountSnippets.length > 0 || page.rewardMentions > 0;
    if (hasReward || page.hasStrictKeyword) {
      hasStrictSelfPage = hasStrictSelfPage || page.hasStrictKeyword;
      evidenceUrls.push(page.finalUrl || page.url);
    }
    if (page.bountyMentions > 0 || page.amountSnippets.length > 0) onSiteBountyPage = true;
  }

  // A direct channel means an own email / form / chat contact, not just a
  // page that tells visitors to submit through a platform.
  const ownPageDirectContact = ownPages.some(
    (p) => p.relevant && (p.emails.length > 0 || p.contactLinks.length > 0),
  );

  const selfChannel = secSelf || ownPageDirectContact;
  const hasPlatform = platformNames.length > 0;

  let classification: Classification;
  if (selfChannel && hasPlatform) classification = "hybrid";
  else if (selfChannel) classification = "self";
  else if (hasPlatform) classification = "platform";
  else classification = "none";

  return {
    domain: r.domain,
    name: r.name,
    classification,
    hasSecurityTxt: Boolean(sec?.found),
    securityTxtUrl: sec?.found ? sec.url : null,
    securityTxtFields: secFields,
    securityTxtContacts: contacts,
    securityTxtPolicy: policy,
    secSelf,
    selfChannel,
    onSiteBountyPage,
    hasStrictSelfPage,
    bountyMentions,
    rewardMentions,
    amountSnippets: unique(amountSnippets).slice(0, 8),
    platformNames: unique(platformNames),
    platformUrls: unique(platformUrls).slice(0, 6),
    emails: unique(emails).slice(0, 8),
    contactLinks: unique(contactLinks).slice(0, 4),
    evidenceUrls: unique(evidenceUrls).slice(0, 6),
  };
}

export type ScoreInput = Analysis & {
  maxTvl: number;
  latestListedAt: number | null;
  audits: number;
  category: string;
};

export type Scored = {
  score: number;
  reasons: string[];
  isPaySignal: boolean;
  freshnessDays: number | null;
};

/**
 * Priority score for "worth hunting now, low competition".
 * Rewards: direct self-hosted channel, explicit pay signal, freshness, mid-size protocol.
 */
export function scoreCandidate(input: ScoreInput, nowMs: number): Scored {
  const reasons: string[] = [];
  let score = 0;

  if (input.classification === "self") {
    score += 40;
    reasons.push("self-hosted channel");
  } else if (input.classification === "hybrid") {
    score += 32;
    reasons.push("hybrid: direct channel + platform");
  } else if (input.classification === "platform") {
    score += 4;
    reasons.push("platform only");
  }

  if (input.hasSecurityTxt) {
    score += 12;
    reasons.push("security.txt on own domain");
  }

  const isPaySignal =
    input.amountSnippets.length > 0 || (input.bountyMentions > 0 && input.rewardMentions > 0);
  if (input.amountSnippets.length > 0) {
    score += 22;
    reasons.push("reward amounts found");
  } else if (input.onSiteBountyPage) {
    score += 16;
    reasons.push("on-site bounty page");
  } else if (input.hasStrictSelfPage) {
    score += 8;
    reasons.push("on-site disclosure page");
  }

  let freshnessDays: number | null = null;
  if (input.latestListedAt) {
    freshnessDays = Math.max(0, Math.round((nowMs / 1000 - input.latestListedAt) / 86400));
    if (freshnessDays <= 60) {
      score += 16;
      reasons.push(`fresh protocol (${freshnessDays}d)`);
    } else if (freshnessDays <= 180) {
      score += 11;
      reasons.push(`recent protocol (${freshnessDays}d)`);
    } else if (freshnessDays <= 365) {
      score += 5;
      reasons.push(`listed under 1y (${freshnessDays}d)`);
    }
  }

  if (input.maxTvl >= 50_000 && input.maxTvl <= 200_000_000) {
    score += 6;
    reasons.push("mid-size TVL");
  } else if (input.maxTvl > 1_000_000_000) {
    reasons.push("mega TVL (busy)");
  }

  if (input.audits > 0) {
    score += 4;
    reasons.push(`${input.audits} audit(s)`);
  }

  return { score, reasons, isPaySignal, freshnessDays };
}

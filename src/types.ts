export type DomainEntry = {
  domain: string;
  url: string;
  name: string;
  names: string[];
  slugs: string[];
  maxTvl: number;
  sumTvl: number;
  category: string;
  categories: string[];
  latestListedAt: number | null;
  twitter: string | null;
  audits: number;
  chains: string[];
  protocolCount: number;
  source: "defillama";
};

export type SecurityTxtInfo = {
  url: string;
  found: boolean;
  status: number | null;
  fields: Record<string, string[]>;
  rawExcerpt: string;
};

export type HomepageLink = { url: string; text: string };

export type PageFinding = {
  url: string;
  finalUrl: string;
  status: number | null;
  title: string;
  textLength: number;
  bountyMentions: number;
  rewardMentions: number;
  hasStrictKeyword: boolean;
  amountSnippets: string[];
  platformRefs: string[];
  platformUrls: string[];
  emails: string[];
  contactLinks: string[];
  hasForm: boolean;
  relevant: boolean;
  foundVia: "securitytxt-policy" | "homepage-link" | "probe";
  error?: string;
};

export type ScanResult = {
  domain: string;
  name: string;
  scannedAt: string;
  shallow?: boolean;
  securityTxt: SecurityTxtInfo | null;
  homepage: {
    url: string;
    finalUrl: string;
    status: number | null;
    title: string;
    links: HomepageLink[];
    platformRefs: string[];
    platformUrls: string[];
    emails: string[];
    error?: string;
  };
  pages: PageFinding[];
};

export type FyiProgram = {
  slug: string;
  name: string;
  domain: string;
  platform: string;
  platform_name?: string;
  kind: string;
  status?: string;
  access?: string;
  reward_min?: number | null;
  reward_max?: number | null;
  reward_max_usd?: number | null;
  currency?: string;
  reward_basis?: string;
  safe_harbour?: string;
  targets_in_scope?: number;
  launched?: string | null;
  as_of?: string;
  official_url?: string;
  page?: string;
  rewards?: Array<{ severity: string; min?: number | null; max?: number | null; currency?: string }>;
  targets_by_type?: Record<string, number>;
  has_original_text?: boolean;
  platform_query?: string;
};

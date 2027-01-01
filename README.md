# web3-selfhosted-bounties

Discover self-hosted Web3 bug bounty programs (direct report channels, no platform middleman, less crowded) from public data.

## Pipeline

1. **Seeds** (`node src/seeds.ts`): pulls every protocol from DefiLlama (`https://api.llama.fi/protocols`) and normalizes website URLs into `data/domains.json` (deduplicated by host, with TVL, category, `listedAt`, audits, twitter).
2. **Directory enrichment** (`node src/fyi.ts`, `node src/fyi-enrich.ts`): pulls every self-hosted and `security.txt` program from the bugbounty.fyi MCP directory (keyless read-only) into `data/fyi-programs.json`, widens the Web3 slice with free-text scope queries, and pulls per-program details (how to report, tracked-since date, security.txt state, summary) into `data/fyi-details.json`. Used to cross-check discovered domains and to surface Web3 programs missing from DefiLlama.
3. **Scan** (`node src/scan.ts`): for each domain, fetches:
   - `/.well-known/security.txt` (and legacy `/security.txt`), parsing RFC 9116 fields;
   - the homepage, collecting on-site links that mention security / bounty / vulnerability / disclosure / whitehat / hall-of-fame;
   - candidate pages (max 4) and, if nothing was discovered, probes `/bug-bounty`, `/bounty`, `/security`.
   Raw evidence is appended to `data/scan-results.jsonl` (resumable).
4. **Report** (`node src/report.ts`): classifies each domain as **self** (own direct channel), **hybrid** (own direct channel plus a platform link), **platform** (only redirects to a platform) or **none**; scores candidates for "worth hunting now, low competition"; writes `report/report.md`, `report/candidates.csv`, `report/candidates.json`, `report/fyi-web3-selfhosted.csv` and `report/stats.json`.

## Tiers

Because the scan runs from a bandwidth-limited link, domains are tiered:

- **deep**: top 250 by TVL, listed in the last 120 days, or audited with TVL >= $1M;
- **shallow**: TVL >= $10k -> only `security.txt` is checked (upgraded to deep automatically when found);
- **skip**: old, unaudited, TVL < $10k.

Set `SCAN_ALL=1` to deep-scan everything, `SCAN_ONLY=domain1,domain2` to scan specific domains, or `SCAN_CONCURRENCY` / `SCAN_LIMIT` to tune the run.

## Usage

```sh
node src/seeds.ts
node src/fyi.ts
node src/fyi-enrich.ts
node src/scan.ts
node src/report.ts
```

Outputs: `report/report.md`, `report/candidates.csv`, `report/candidates.json`, `report/fyi-web3-selfhosted.csv`, `report/stats.json`.

## Live site

Static dashboard in `site/` (`index.html`, `site.css`, `site.js`, `data.js`, self-hosted fonts). `node src/site.ts` regenerates `site/data.js` from the report.

- Primary: https://web3-selfhosted-bounties.pages.dev/ (Cloudflare Pages: `wrangler pages deploy site --project-name web3-selfhosted-bounties --branch main`)
- Mirror: https://site-hoseims-projects.vercel.app/ (Vercel: `vercel deploy --prod --yes` from `site/`)
- Mirror: https://hosein-ul.github.io/web3-selfhosted-bounties/ (GitHub Pages, served from `docs/`)

## Cloud run (GitHub Actions + GitHub Pages)

`.github/workflows/scan.yml` runs the whole pipeline on a GitHub-hosted runner (daily at 03:17 UTC, on every push to `main`, or manually via `workflow_dispatch`). It deep-scans all seeded domains (`SCAN_ALL=1`), rebuilds the report, regenerates `site/data.js`, copies the site to `docs/` and commits the fresh results back to the repo. GitHub Pages serves `docs/`; Cloudflare Pages and Vercel are manual redeploys of `site/`.

Manual run: `gh workflow run scan.yml -R hosein-ul/web3-selfhosted-bounties`

## Notes from the first run

The scan runs from a slow/throttled link, so the bundled `data/scan-results.jsonl` is a 96-domain pilot (top 45 by TVL, freshest 60 by listing date); the full tier plan (`deep` = top 250 + listed <= 120d + audited >= $1M; `shallow` = TVL >= $10k security.txt check; skip = old low-TVL) is ready to run in the background with `SCAN_CONCURRENCY=5` (roughly 2-4s per domain on that link).

Requires Node.js >= 24 (native TypeScript type-stripping, no dependencies).

## Ethics

Only public pages of the projects' own websites are fetched (passive discovery). No target, contract or endpoint is probed. Always confirm the current policy, scope and reward terms on the linked evidence page before researching a program.

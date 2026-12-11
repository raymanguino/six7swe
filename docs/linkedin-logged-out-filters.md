# LinkedIn logged-out search filters

The scraper worker searches LinkedIn logged out: headless Chrome, no session, the URL from
`buildLinkedInJobListUrl` (`backend/src/services/jobFetchers/linkedin/url.ts`). A profile's
filters (#315) become URL parameters on that search. This page records which of them LinkedIn
has been shown to honour, how that was checked, and how to check again (#340).

| Parameter          | Profile filter     | Status (2026-12-11) |
| ------------------ | ------------------ | ------------------- |
| `f_VJ=true`        | Verified jobs only | Inconclusive        |
| `f_E`              | Experience level   | Inconclusive        |
| `f_WT`             | Workplace type     | Inconclusive        |
| `f_JT`             | Employment type    | Inconclusive        |
| `f_TPR=r<seconds>` | Date posted        | Inconclusive        |

No filter is confirmed honoured, so the verified toggle stays "Verified jobs only (best
effort)", with a note that the logged-out search may ignore it.

## Method

`pnpm --filter @six7swe/backend linkedin:filters` (`backend/scripts/linkedin-filter-check.ts`;
pure parts in `backend/scripts/linkedin-filter-report.ts`) runs the worker's own search,
`LinkedIn.fetchSearchResults`, page 0 only:

1. **Baseline.** The keywords and location, past week (`f_TPR=r604800`), no experience level,
   employment type or workplace type, not verified-only. Only `f_TPR` is sent.
2. **One variant per filter**, each the baseline plus one value that should visibly shrink a
   broad search if honoured: `f_VJ=true`, `f_E=1` (internship), `f_WT=2` (remote), `f_JT=C`
   (contract), and `f_TPR=r3600` (past hour instead of past week).
3. **Several runs** (`--runs`, default 2). The overlap (Jaccard index of job ids) between the
   baselines of different runs is the noise floor: how much results drift with no filter change.
4. **Ids.** Each variant's ids are compared with its run's baseline. A variant whose overlap stays
   within 0.2 of the noise floor in any run is **ignored**. One that falls well below it in every
   run changed the results.
5. **Job pages.** The first `--details` (default 5) jobs of each variant are opened and checked
   against the filter: "Seniority level" and "Employment type" from the criteria list, the
   relative posted time, "Remote" in the location or title, and a verification badge in the top
   card. A changed result set is **honoured** unless most pages that show the value contradict
   it. Logged-out pages have no workplace field and may not show a verified badge, so for
   `f_WT` and `f_VJ` a page that does not show the value counts as unknown, never as a mismatch.

It is polite by design: one page at a time, `--delay-ms` (default 8 s, at least 3 s) between
loads, and it **stops at the first sign-in wall, challenge or failed search** instead of retrying
around it. Every filter it did not finish is reported **inconclusive**.

### Rerunning

```sh
pnpm --filter @six7swe/backend browsers:install   # once, if Chrome is not installed
pnpm --filter @six7swe/backend linkedin:filters -- --runs 2 --details 5 --out filters.json
# Options: --keyword "Software Engineer" (repeatable), --geo 105149290, --only f_VJ (repeatable)
```

It needs no database or secrets. The output prints the counts and overlaps per run and a
verdict per filter; `--out` also writes the ids, the job page facts and the verdicts as JSON.
Update the table above with the result.

## Results

### 2026-12-11: inconclusive (blocked)

Keywords `Software Engineer`, geoId `105149290` (Ontario), from a residential connection on
Windows, Chrome 158 headless. LinkedIn served a sign-in wall or a challenge to most requests, so
no filtered search was compared and the check was stopped, as its rules require:

- Twice, a fresh browser's first load of the baseline URL served an obfuscated script challenge
  page (it sets a cookie, then a meta refresh to `https://www.linkedin.com`) with no job cards.
- `LinkedIn.fetchSearchResults` (two attempts each) for the baseline succeeded twice, returning
  60 job cards with the same first ids both times, and failed twice: the first attempt ended on
  the `Log In or Sign Up` home page, the second was redirected to `/authwall?trk=bf`.
- After one of those challenges, the next search load and the job page `/jobs/view/<id>/` in
  the same browser were both redirected to `/authwall?trk=bf` ("Sign Up | LinkedIn").

Overall two of about ten logged-out search loads returned results, and no job page did. No
variant was run, so there is no evidence either way for any filter.

### Earlier: PR #328 (#316)

Plain HTTP requests (no Chrome) to `/jobs/search/` returned near-identical results with and
without `f_VJ=true`, and changing `f_E` and `f_WT` made no visible difference either. That
suggests the server-rendered page ignores filters in general, but it was not the scraper's path,
so it was also recorded as inconclusive.

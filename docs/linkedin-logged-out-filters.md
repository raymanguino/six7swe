# LinkedIn logged-out search filters

The job hunter scrapes LinkedIn's public (logged-out) job search
(`backend/src/services/jobFetchers/linkedin/url.ts`). Which URL filters that page
honours was checked by hand on 2026-12-11 (#340). Only the date posted filter
(`f_TPR`) is sent; the others are not. The date range is chosen per refresh (Auto, or a
preset from 24 hours to a month), not stored on the profile (#368); LinkedIn accepts any
length in seconds, so each choice is sent as `f_TPR=r<seconds>`.

| Parameter | Meaning | Logged-out result |
| --- | --- | --- |
| `f_TPR=r<seconds>` | Date posted | Honoured |
| `f_E=1` | Experience level | Ignored |
| `f_JT=C` | Employment type | Ignored |
| `f_WT=2` | Workplace type | Ignored |
| `f_VJ=true` | Verified jobs only | Ignored |

## Method

Run it again by hand when LinkedIn changes, or before sending another filter. Use a
logged-out private browser window; do not use the scraper.

1. Open the baseline, with the filters held fixed apart from the one under test:
   `https://www.linkedin.com/jobs/search/?keywords=%22Software+Engineer%22&geoId=105149290&f_TPR=r604800&sortBy=DD`
   Note the result count and the first five job titles.
2. Reload the baseline at the end too: the top five must match the first load, or
   the listing moves too fast to compare and the test needs a quieter moment.
3. Open the same URL with one extra parameter at a time (`&f_VJ=true`, `&f_E=1`,
   `&f_WT=2`, `&f_JT=C`) and compare the count and the top five with the baseline.
4. A filter is honoured only if the count and the listing change. The same count and
   the same top five means LinkedIn ignored it.
5. As a control, change `f_TPR=r604800` to `f_TPR=r3600`: it must change both.

## Results (2026-12-11)

"Software Engineer", `geoId=105149290` (Ontario), `f_TPR=r604800`, `sortBy=DD`:

- Baseline: "2,000+" results. The top five were identical at the start and the end.
- `f_VJ=true`, `f_E=1`, `f_WT=2`, `f_JT=C`: each gave the same count and the same top
  five as the baseline, so each is ignored.
- `f_TPR=r3600`: 50 results with a different top five, so it is honoured.

## What follows

- Experience level and employment type are applied after scraping (#350): each job
  page's criteria list shows a "Seniority level" and an "Employment type", and a
  refresh skips a job whose known value the profile did not choose.
- The profile columns `workplace_types` and `verified_only` stay in the database and
  the API still accepts them, but nothing uses them: logged-out job pages show no
  workplace field and no verified badge.
- A search page lists only its first batch of results. Loading more through
  `seeMoreJobPostings` is #351.

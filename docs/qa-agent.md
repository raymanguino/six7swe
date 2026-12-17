# QA agent

The QA agent reads every pull request with an LLM (MiniMax) and posts its
findings as one pull request review. It is **advisory**: it runs in
`comment-only` mode, comments, and never blocks a merge. Every pull request
still needs a human approval, except Dependabot dependency updates, which the
bot account approves when CI is green.

## How it works

```
pull request opened / pushed / edited / reopened / marked ready
  -> .github/workflows/qa-review.yml           job "QA agent review"
       checks out base.sha                     the agent's code is never the PR's code
       pnpm --filter @six7swe/backend qa:review   (backend/scripts/review-pr.ts)
         reads the diff through the GitHub REST API
         builds a bounded, tiered diff         backend/src/domain/qa/diff.ts
         asks MiniMax for findings             backend/src/services/ai/prompts/prReview.ts
         sanitizes them against what the model was shown, decides the gate
                                               backend/src/domain/qa/verdict.ts
         posts one review with GITHUB_TOKEN, logs one QA_STATS line
       exit 1 only when the gate blocks        never, in comment-only mode
```

- **Triggers.** `opened`, `synchronize`, `reopened`, `ready_for_review` and
  `edited` (the title and description are review inputs). A new push cancels
  the run in flight for the same pull request.
- **Skipped runs.** Drafts and fork pull requests are skipped, and a skipped
  required check counts as passing. Dependabot pull requests are reviewed:
  `MINIMAX_API_KEY` is also in the Dependabot secret store.
- **The agent's code comes from `base.sha`.** The workflow checks out the
  base commit and reads the diff through the API, so no pull request code is
  fetched or executed.
- **The diff is bounded and tiered.** `REVIEW_DIFF_BUDGET` in `diff.ts` allows
  8,000 characters per file and 60,000 in total. Lockfiles are listed but never
  patched. When the budget cannot cover everything, files are kept by tier:
  runtime source first, then schema, migrations and configuration, then tests,
  then documentation, then generated data. The model is told which files and
  patches it did not see, and the review says so too. `pnpm pr:size [--base
<branch>]` runs a branch's committed diff through the same code and exits 1
  when files would be dropped.
- **The prompt is versioned.** The system prompt is
  `backend/src/services/ai/prompts/prReview.ts`. Changing its text means adding
  a row to `REVIEW_PROMPT_VERSIONS` in `backend/src/domain/qa/promptVersion.ts`
  and updating the hash pinned in its test; the test fails if the bump is
  forgotten. Findings are only comparable within one prompt version.
- **Findings are sanitized against what the model was shown.** A finding that
  points at a file or line outside the shown diff is dropped (`verdict.ts`).
  The model is also told that findings about code it cannot see are capped at
  `minor`.
- **One review per run.** The review carries `REVIEW_MARKER`, which lets a
  later run find and dismiss requests for changes the agent posted earlier.
  Each run logs one
  `QA_STATS` line (runtime, tokens, coverage, findings dropped by reason, gate
  outcome, prompt version), which `qa:calibration` reads.

## Comment-only mode

`REVIEW_MODE: comment-only` is set in `.github/workflows/qa-review.yml`.

- `QA agent review` is still a required status check on `main` (ruleset
  `12656541`, with `Lint, test and build`), but it always exits 0. Its
  `fail`, `manual-review` and `fail-closed` outcomes never turn the check red.
- The review body does not show the gate outcome. It shows the findings, how
  much of the pull request the model read, and, when they apply, the reasons a
  human should look closely, as advice:
  - the pull request touches a protected path (`DEFAULT_PROTECTED_PATTERNS` in
    `verdict.ts`: workflows, the agent's own code, the schema and migrations,
    the auth code, the dependency manifests including `pnpm-lock.yaml`)
  - the diff budget dropped whole files
- **Do not rename the job without updating the ruleset.** A required check is
  matched by the job's `name:`. A renamed job never reports, so every pull
  request waits on a check that never comes. Both required checks are tied to
  the GitHub Actions integration (`integration_id: 15368`).
- `enforce` mode still exists in the code (`decideGate` in `verdict.ts`), but
  nothing uses it. Switching `REVIEW_MODE` to `enforce` would make the check
  fail on a `blocker` or `major` finding, on `manual-review`, and on a review
  that could not be completed.

## Why it stays advisory

The agent was calibrated against hand-judged findings (#59) to decide whether
its check could become a blocking gate. It could not, and #59 closed as not
planned on 2026-12-14. The final figures, from the `qa:verdicts` and
`qa:calibration` reports on #59:

| Measure                                              | Result                                            | Bar                                   |
| ---------------------------------------------------- | ------------------------------------------------- | ------------------------------------- |
| Blocker/major precision, latest prompt (v7)          | 6 real of 9 (66.7%)                               | 80% or more                           |
| Blocker/major precision, all prompt versions         | 24 real of 51 (47.1%, 1 unsure excluded)          | 80% or more                           |
| Recall on pull requests read independently           | 0 of 2 defects found, over 3 pull requests        | high enough to replace a human reader |
| Enforce-mode outcome changed on a re-reviewed commit | 6 of 17 commits (35.3%)                           | a few percent at most                 |
| Findings changed on a re-reviewed commit             | 15 of 37 commits (40.5%)                          |                                       |
| Would have blocked if enforced                       | 110 of 184 reviews (59.8%); 91 were manual-review | mostly real defects                   |

- **Precision is too low and the sample is too small.** Only 9 judged
  blocker/major findings exist on the current prompt; the bar was 15.
- **The main failure mode is judging code outside the diff.** Wrong findings
  assume the body of a function, a library default or a caller the model was
  not shown. Capping such findings at `minor` (prompt v6) helped, but wrong
  `major` findings still came from misreading code the model was shown.
- **The same commit gets different findings.** With no code change, a re-run
  produces a different set of findings about 40% of the time and a different
  gate outcome about 35% of the time. A check whose result changes on a re-run
  cannot gate a merge.
- **Recall is the deciding gap.** A blocking check only adds value if it
  replaces a human review, and the agent missed both real defects found on the
  pull requests read independently. While a human approves every pull request,
  a blocking check adds little beyond an extra admin bypass when a finding is
  wrong.
- **A flip would also be noisy.** Every Dependabot pull request touches
  `pnpm-lock.yaml`, so each would be `manual-review`, and so would any pull
  request whose diff drops whole files.

What would reopen the question: a goal of auto-merging a defined class of
non-dependency pull requests on the agent's say-so, together with a plan to
measure recall on that class.

## Calibration tools

`backend/qa/verdicts.json` holds the hand-judged findings and the ground truth
for pull requests read independently. The scripts still work; nothing runs
them on a schedule. All commands run from the repository root and need a token
in `GH_TOKEN` or `GITHUB_TOKEN` (read-only **Actions** and **Pull requests**,
or `GH_TOKEN=$(gh auth token)`). GitHub deletes workflow logs after about 90
days, so a finding not synced inside that window cannot be filled in later.

| Command                                                | What it does                                                                                                                                                                                                                   |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm --filter @six7swe/backend qa:verdicts`           | Renders Markdown: blocker/major precision (overall and per prompt version), minor/nit usefulness, missed findings and recall, and how many posted findings have a verdict.                                                     |
| `pnpm --filter @six7swe/backend qa:verdicts --sync`    | Adds a row to `verdicts.json` for each finding ID the runs logged that the file lacks. It never changes `verdict`, `sameAs` or `note`, which are filled in by hand.                                                            |
| `pnpm --filter @six7swe/backend qa:verdicts --check`   | Validates the file only: unique IDs, `sameAs` on the same pull request and pointing at the first sighting, a verdict that fits the severity, `foundBy` crediting only `real` or `useful` findings.                             |
| `pnpm --filter @six7swe/backend qa:verdicts --offline` | Renders from the file alone, without reading GitHub.                                                                                                                                                                           |
| `pnpm --filter @six7swe/backend qa:calibration`        | How often the agent would have blocked under `enforce` (blocking findings and `manual-review` by cause), how often the outcome changed across reviews of one commit, runtime, tokens, coverage and findings dropped by reason. |

Known limit: `readRun` in `backend/scripts/qa-runs.ts` reads
`/actions/runs/{id}/jobs` without `filter=all`, so re-running a review replaces
the original attempt's stats instead of adding a second review. Re-runs do not
move the variance count.

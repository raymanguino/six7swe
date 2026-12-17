# QA agent

The QA agent reads every pull request with an LLM (MiniMax) and posts its
findings as one pull request review. It is **advisory**: it runs in
`comment-only` mode, comments, and does not block a merge on its findings. It
never approves. Every pull request needs an approval before it merges, and
that approval is the control.

## How it works

```
pull request opened / pushed / edited / reopened / marked ready
  -> .github/workflows/qa-review.yml           job "QA agent review"
       checks out base.sha                     the agent's code comes from the base branch
       pnpm --filter @six7swe/backend qa:review   (backend/scripts/review-pr.ts)
         reads the diff through the GitHub REST API
         builds a bounded, tiered diff         backend/src/domain/qa/diff.ts
         asks MiniMax for findings             backend/src/services/ai/prompts/prReview.ts
         sanitizes them against what the model was shown, decides the gate
                                               backend/src/domain/qa/verdict.ts
         posts one review with GITHUB_TOKEN, logs one QA_STATS line
       exit 1 on a blocking gate (enforce only), a configuration error, or a setup/runner failure
```

- **Triggers.** `opened`, `synchronize`, `reopened`, `ready_for_review` and
  `edited` (the title and description are review inputs). A new push cancels
  the run in flight for the same pull request.
- **Skipped runs.** Drafts and fork pull requests are skipped, and a skipped
  required check counts as passing. Dependabot pull requests are reviewed:
  `MINIMAX_API_KEY` is also in the Dependabot secret store.
- **The agent's code comes from `base.sha`.** The workflow checks out the
  base commit and reads the diff through the API, so no pull request code is
  fetched or executed. This is defence in depth, not a hard boundary: the
  trigger is `pull_request`, so GitHub reads `qa-review.yml` itself from the
  pull request's merge ref, and a same-repository pull request that edits it
  can change the checkout ref or the exit-code mapping. That is why
  `.github/workflows/**` and `.github/actions/**` are protected paths and why
  human review is the real control.
- **The diff is bounded and tiered.** `REVIEW_DIFF_BUDGET` in `diff.ts` allows
  8,000 characters per file and 60,000 in total. Lockfiles are listed but never
  patched. When the budget cannot cover everything, files are kept in this
  order:
  - pinned files first (`.github/**`, `.railway/**`, `.claude/**`, agent
    instruction files `CLAUDE.md` and `AGENTS.md`, `package.json`,
    `railway.json`, Dockerfiles, any `auth/` directory, and `routes/access.ts`,
    `plugins/auth.ts` and `domain/jobHunt/identity.ts`; see `isPinnedPath`)
  - then tier 0, runtime source (`src/**`, `scripts/**`) that is not a test
  - tier 1, schema, migrations and configuration
  - tier 2, tests, fixtures and snapshots
  - tier 3, documentation
  - tier 4, generated data (migration metadata)

  The model is told which files and patches it did not see, and the review says
  so too. `pnpm pr:size [--base <branch>]` runs a branch's committed diff
  through the same code and exits 1 when files would be dropped.

- **The prompt is versioned.** The system prompt is
  `backend/src/services/ai/prompts/prReview.ts`. Changing its text means adding
  a row to `REVIEW_PROMPT_VERSIONS` in `backend/src/domain/qa/promptVersion.ts`
  and updating the hash pinned in its test; the test fails if the bump is
  forgotten. Findings are only comparable within one prompt version.
- **Findings are sanitized against what the model was shown** (`verdict.ts`).
  A finding that names a file the model was not shown is dropped. A finding that
  names a line outside the shown diff keeps its message and loses the line. A
  finding with no file is kept. A steering finding that names an unknown file
  becomes a general finding. The prompt also caps findings about code outside
  the diff at `minor`.
- **One review per run.** The review carries `REVIEW_MARKER`, which lets a
  later run find and dismiss requests for changes the agent posted earlier.
  Each run logs one `QA_STATS` line (runtime, tokens, coverage, findings
  dropped by reason, the outcome `enforce` mode would have produced, prompt
  version), which `qa:calibration` reads.

## Comment-only mode

`REVIEW_MODE: comment-only` is set in `.github/workflows/qa-review.yml`.

- `QA agent review` is a required status check on `main`, alongside
  `Lint, test and build`. For a configured run, every outcome of the review
  exits 0: `decideGate` returns `pass`, or `fail-closed` when the review could
  not be completed, and neither fails the check. Configuration errors (a missing
  `MINIMAX_API_KEY`, `GITHUB_TOKEN` or `PR_HEAD_SHA`; for example, if the
  secret is missing from the Dependabot store, a Dependabot run fails on
  configuration) and setup or runner failures (a failed
  install, the 15-minute job timeout) still turn the check red.
- `fail` and `manual-review` are the outcomes `enforce` mode would have
  produced (`decideEnforceOutcome`). In `comment-only` mode they are only
  counted in `QA_STATS` and drive nothing. `enforce` mode is still in the code;
  setting `REVIEW_MODE: enforce` would make the check fail on a `blocker` or
  `major` finding, on `manual-review` and on an incomplete review.
- The review body does not show a gate outcome. It shows the findings, how
  much of the pull request the model read, and, when they apply, advice for the
  human reviewer:
  - the pull request touches a protected path (`DEFAULT_PROTECTED_PATTERNS` in
    `verdict.ts`: workflows, the agent's own code, the schema and migrations,
    the auth code, the dependency manifests including `pnpm-lock.yaml`)
  - the diff budget dropped whole files
  - the pull request is too large for a complete review (more files omitted
    than a threshold), with a suggestion to split it
- **Do not rename the job without updating the ruleset.** A required check is
  matched by the job's `name:`. A renamed job never reports, so every pull
  request waits on a check that never comes.

## Limits

- The review is LLM output over untrusted text: the pull request title,
  description and diff. It can be steered, and it can miss defects.
- The prompt has untrusted-input and steering rules, and steering findings are
  capped at `minor`. A steered model could still relabel a real defect as
  steering, which downgrades it; this is a known residual risk (see
  `consolidateSteeringFindings` in `verdict.ts`). The finding is still shown.
- Per-file truncation at 8,000 characters leaves the tail of a large patch
  unread without raising the partial-coverage notice. Only omitted files raise
  it.
- Only a human approval is a control. The agent's check never approves, and
  its findings are a second reader's comments.

## Why it is advisory

Calibration of the agent's judged findings (reports on
[#59](https://github.com/raymanguino/six7swe/issues/59), 2026-12-14) shows its
check is not reliable enough to block a merge (decision record:
[The QA agent stays advisory](./decisions.md#the-qa-agent-stays-advisory)):

| Measure                                              | Result                                            | Target                      |
| ---------------------------------------------------- | ------------------------------------------------- | --------------------------- |
| Blocker/major precision, prompt v7                   | 6 real of 9 (66.7%)                               | 80% (`PRECISION_TARGET`)    |
| Blocker/major precision, all prompt versions         | 24 real of 51 (47.1%, 1 unsure excluded)          | 80% (`PRECISION_TARGET`)    |
| Recall on pull requests read independently           | 0 of 2 defects found, over 3 pull requests        |                             |
| Enforce-mode outcome changed on a re-reviewed commit | 6 of 17 commits (35.3%)                           | a few percent at most (#59) |
| Findings changed on a re-reviewed commit             | 15 of 37 commits (40.5%)                          |                             |
| Would have blocked if enforced                       | 110 of 184 reviews (59.8%); 91 were manual-review |                             |

- **The check is advisory because its findings are not precise enough.** Fewer
  than half of all judged blocker/major findings were real.
- **The main failure mode is judging code outside the diff.** Wrong findings
  assume the body of a function, a library default or a caller the model was
  not shown. Findings about unseen code are capped at `minor`, but wrong `major`
  findings also come from misreading code the model was shown.
- **The same commit gets different findings.** A second review of the same,
  unchanged commit (for example after a later push or an `edited` event)
  changed the enforce-mode outcome on 35.3% of commits (6 of 17) and the
  findings on 40.5% (15 of 37). A check whose result changes between reviews of
  the same code cannot gate a merge.
- **Recall is low.** The agent missed both real defects found on the pull
  requests read independently. A blocking check only adds value if it replaces
  a human review, and while a human approves every pull request it would add
  little beyond an extra admin bypass when a finding is wrong.
- **Enforcing would also be noisy.** Every Dependabot pull request touches
  `pnpm-lock.yaml`, so each would be `manual-review`, and so would any pull
  request whose diff drops whole files.

## Calibration tools

`backend/qa/verdicts.json` holds the hand-judged findings and the ground truth
for pull requests read independently. The scripts work, and nothing runs them
on a schedule. All commands run from the repository root. Every command except
`--check` and `--offline` needs a token in `GH_TOKEN` or `GITHUB_TOKEN`
(read-only **Actions** and **Pull requests**, or `GH_TOKEN=$(gh auth token)`).
GitHub deletes workflow logs after about 90 days, so a finding not synced
inside that window cannot be filled in later.

| Command                                                | What it does                                                                                                                                                                                                                   |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm --filter @six7swe/backend qa:verdicts`           | Renders Markdown: blocker/major precision (overall and per prompt version), minor/nit usefulness, missed findings and recall, and how many posted findings have a verdict.                                                     |
| `pnpm --filter @six7swe/backend qa:verdicts --sync`    | Adds a row to `verdicts.json` for each finding ID the runs logged that the file lacks. It never changes `verdict`, `sameAs` or `note`, which are filled in by hand.                                                            |
| `pnpm --filter @six7swe/backend qa:verdicts --check`   | Validates the file only, without a token: unique IDs, `sameAs` on the same pull request and pointing at the first sighting, a verdict that fits the severity, `foundBy` crediting only `real` or `useful` findings.            |
| `pnpm --filter @six7swe/backend qa:verdicts --offline` | Renders from the file alone, without a token or reading GitHub.                                                                                                                                                                |
| `pnpm --filter @six7swe/backend qa:calibration`        | How often the agent would have blocked under `enforce` (blocking findings and `manual-review` by cause), how often the outcome changed across reviews of one commit, runtime, tokens, coverage and findings dropped by reason. |

Known limit: `readRun` in `backend/scripts/qa-runs.ts` reads
`/actions/runs/{id}/jobs` without `filter=all`, so re-running a review replaces
the original attempt's stats instead of adding a second review. Re-runs do not
move the variance count.

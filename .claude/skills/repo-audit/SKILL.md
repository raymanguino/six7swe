---
name: repo-audit
description: Audit this repository's documentation and code for drift (docs that no longer match the code, history instead of current state, stale issue references, leftovers from retired features, unused code, out-of-date screenshots, GitHub housekeeping) and file each new finding as a GitHub issue under one epic per run. Read-only apart from creating issues. Run monthly by a scheduled task, or by hand with /repo-audit [--dry-run].
argument-hint: [--dry-run]
---

Audit six7swe for drift and file what you find. The repository is public and is shown to recruiters, hiring managers and engineers during job interviews, so drift costs more here than in most projects.

Arguments: `$ARGUMENTS`. With `--dry-run`, print the findings and create nothing.

## Rules

- **Read-only.** Never edit or commit files, never push, never delete branches or anything else, never close, merge or comment on issues or PRs. The only write is creating issues (and linking them as sub-issues), and none with `--dry-run`.
- **Evidence or nothing.** Every finding names the file and line, or the command whose output shows it. Verify each one before filing it: read the code, don't infer from names.
- **No duplicates.** Before filing, list open issues (`gh issue list --state open --limit 200`) and search for the file or symbol (`gh issue list --search '<term>' --state all`). File names and symbols come from the repository, so put each term in single quotes, never double quotes, and don't search for a term that itself contains a single quote. A finding an open issue already covers is skipped, and listed as "already tracked (#N)" in the summary. An issue closed as not planned is a decision: don't re-file it.
- **Current state only.** Judge docs against what the code does now. Decision history belongs in `docs/decisions.md`, nowhere else.
- **Don't mention `@copilot` or any other bot.** Don't name review subagents in issues.

## The audience map

- `README.md` is for recruiters and hiring managers: what the project is, proof that it works (live links, screenshots), the main features, the stack, and a short quickstart. No env-var tables, migration names or issue numbers.
- `docs/` is for engineers, indexed by `docs/README.md`. The package READMEs (`backend/`, `frontend/`, `knowledge/`, `api/`) say what the package is, how to run and test it, and link into `docs/`.
- `CLAUDE.md` and `.github/*.md` are for agents. Judge them for accuracy, not audience.

If the layout has changed since this skill was written, audit the layout as it is and report the difference.

## Checklist

Work through every section. Keep notes as you go: each finding needs a location, what is wrong, and what is true now.

1. **Docs against code.** For every Markdown file in the map above, check each concrete claim against the code:
   - routes, status codes, response shapes (for example, `/fitcheck` streams NDJSON);
   - env vars and their defaults;
   - table and column names;
   - scripts and commands (do they exist in `package.json`?);
   - file paths (do they exist?);
   - Node and tool versions;
   - limits and caps (compare with the constants in the code);
   - feature lists.

   Prioritise the README and the docs for the main features: the RAG pipeline (retrieval, Cohere reranker, eval set), the knowledge service (risk scan, owner gate), the job hunter (queue, worker, LinkedIn loading) and the QA agent.

2. **Current state only.** Flag narration of history ("used to", "no longer", "was removed", "previously", "phase 2", dated status tables) in docs and code comments. Comments that describe runtime behaviour ("a row that is no longer claimed") are fine.
3. **Stale references.** Collect every `#N` in the docs and in code comments (`git grep -nE '#[0-9]+\b' -- '*.md' 'backend/src' 'knowledge/src' 'frontend/src'`). Check its state with `gh issue view N --json state,title,stateReason`. Flag text that describes closed work as pending ("is #351", "tracked in #116"), and links to issues closed as not planned that are presented as plans.
4. **Leftovers from retired features.** Search code, config and docs for concepts the docs say are gone (start from the "Out of scope" and history notes in `docs/decisions.md`, and from removed env vars). Flag code paths, env vars, columns, dependencies or ignore-file lines that only served something retired.
5. **Unused code and dependencies.** Run knip: `pnpm knip` if the repository has it, otherwise `DATABASE_URL=postgres://x@127.0.0.1/x pnpm dlx knip@5 --reporter compact`. Report unused files and dependencies after checking each one by hand. knip can't see config read by other tools (`.railway/railway.ts`, `.puppeteerrc.cjs`). Ignore exports used only by tests.
6. **API collections.** Every route registered in `backend/src/routes` and `knowledge/src` should have a Bruno request under `api/`. Skip this if a test already enforces it.
7. **Screenshots.** Compare each image the README or docs embed with the current UI: labels in `frontend/src/components/Header.tsx` and the page components, features added since the image's last commit (`git log -1 --format=%cs -- <image>`), and main screens with no image at all.
8. **GitHub housekeeping** (`gh api`):
   - remote branches with no open pull request;
   - deployment environments with no deployment in 90 days;
   - Actions secrets no workflow references (`gh secret list`, then `grep -r` the name in `.github/` and the scripts);
   - whether **Automatically delete head branches** is still on.
9. **Issue hygiene.** Open issues whose work has already landed (search merged PRs), and epics whose sub-issues are all closed.

## Filing

1. Group the findings into issues that fit one pull request each, along the repository's natural seams (docs by audience, then schema → services → routes → frontend). Tests ship with the code they test.
2. Look for this month's epic first: `gh issue list --state all --label epic --search 'in:title "epic: audit YYYY-MM findings"'`, then keep only an exact title match. If it exists, an earlier run was interrupted: reuse it, read its sub-issues (`gh api repos/{owner}/{repo}/issues/<epic>/sub_issues`), and file and link only the findings none of them covers. Otherwise create one epic: title `epic: audit YYYY-MM findings`, labels `epic` plus `documentation` or `refactor`. Its body:
   - why the audit ran;
   - a short summary of what was found;
   - what was checked and found clean;
   - the findings that were already tracked.
3. Create each sub-issue, with the repository's labels (`gh label list`). Its body:
   - starts with `Part of #<epic>.`;
   - then a short problem statement with the evidence;
   - `## Scope` as a list;
   - `## Done when`.

   Link each one to the epic as a sub-issue:

   ```sh
   ID=$(gh api repos/{owner}/{repo}/issues/<N> --jq .id)
   gh api -X POST repos/{owner}/{repo}/issues/<epic>/sub_issues -F sub_issue_id=$ID
   ```

4. With no new findings, create nothing. Report "clean".

## Report

End with a summary:

- the epic and sub-issues created, each with its title;
- the findings skipped as already tracked;
- what was checked and found clean;
- anything you could not check, and why (for example, `gh` could not reach an API).

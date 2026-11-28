# Railway shared variables

How `.railway/railway.ts` sets each secret that several services use in one place (#256). Plan and
apply as in [Changing Railway config](../DEPLOYMENT.md#changing-railway-config).

## Sources

| Variable | Source | Used by |
|---|---|---|
| `MINIMAX_API_KEY`, `MINIMAX_API_KEY_SECONDARY` | Shared variable | backend, job-worker, knowledge |
| `KNOWLEDGE_SERVICE_KEY` | Shared variable | backend, job-worker, knowledge |
| `OWNER_AUTH_ID` | Shared variable | backend, job-worker, knowledge |
| `KNOWLEDGE_OWNER_KEY` | backend | knowledge (reference) |
| `SUPABASE_URL` | backend | knowledge (reference) |
| `DATABASE_WORKER_URL` | backend | job-worker, as its `DATABASE_URL` (reference) |

`KNOWLEDGE_URL` is one literal in `railway.ts` (`knowledgeUrl`).

## How the apply treats them

- A **shared variable** (`shared.NAME` in `railway.ts`, stored as `${{shared.NAME}}`) is created
  in the dashboard, Project Settings -> Shared Variables: the SDK can reference one but not define
  it. Railway documents typing that reference as enough, and sharing from the dashboard as
  creating the same reference ([Railway docs](https://docs.railway.com/guides/variables)), so do
  not share these from the dashboard: `railway.ts` already declares every service that uses one,
  and no other service may.
- A **reference** (`backend.env.NAME`) gives the other service only that variable, under the name
  `railway.ts` gives it, never the source's whole environment.
- `variables: managed` covers service variables only. A plan lists no shared variables, so an
  apply neither creates nor deletes one, and it does not check that one exists. What a reference
  to a missing variable resolves to (empty, or the literal `${{...}}` text) is not documented and
  has not been tried here, so never apply with one missing: a wrong value may not stop a service
  at startup.
- The apply turns each service's own value into its reference in place (an update, not a
  destroy). Railway keeps no copy of the value it replaced.
- `MINIMAX_API_KEY_SECONDARY` is referenced on all three services, so the shared variable must
  exist even without a second key. An empty value is treated as unset by the backend
  (`services/minimaxService.ts`) and the knowledge service (`config/env.ts`). If the dashboard
  will not save an empty value, remove the variable from the three services in `railway.ts`
  instead.

## Rotating

- `KNOWLEDGE_SERVICE_KEY` or `KNOWLEDGE_OWNER_KEY`: change it at its source, redeploy the
  knowledge service first, then the backend and the worker. Calls answer 401 until all have
  redeployed. `KNOWLEDGE_OWNER_KEY` must differ from `KNOWLEDGE_SERVICE_KEY` (the knowledge
  service refuses to start otherwise).
- The MiniMax keys: change the shared variable, redeploy all three services, and revoke the old
  key at MiniMax only after all three run the new one.
- `OWNER_AUTH_ID` and `SUPABASE_URL`: change at the source, redeploy every service that uses it.
  The worker role URL: see
  [Scraper worker](../DEPLOYMENT.md#6-scraper-worker-and-scheduled-refreshes).

## Switching from per-service copies (once)

1. Record the old values. For each variable in the table, compare the backend's, the worker's
   and the knowledge service's values; if any differ, stop and find out why. Keep a copy of every
   old value in a password manager until step 4: the apply overwrites them in place, and Railway
   cannot give them back.
2. In Project Settings -> Shared Variables, create `MINIMAX_API_KEY`, `MINIMAX_API_KEY_SECONDARY`,
   `KNOWLEDGE_SERVICE_KEY` and `OWNER_AUTH_ID` with the recorded values (do not share them to
   services).
3. Before applying: confirm that each of the four exists under exactly that name and is
   non-empty (`MINIMAX_API_KEY_SECONDARY` may be empty only when there is no second key), and
   that every `→ shared.*` line in `railway config plan` names one you created. The plan must show
   only `Update variable` entries and nothing to destroy. Do not apply until all of this holds.
   Then `railway config apply`.
4. In the dashboard, check each service's resolved values against the recorded ones. The
   redeployed services come up healthy, and the worker logs `Job worker started`. Then delete the
   temporary copy of the old values.

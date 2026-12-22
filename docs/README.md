# Docs

Engineering docs for six7swe. The repo's root `README.md` is the overview; the files here go deeper.

| Doc | What it holds | For |
|---|---|---|
| [setup.md](./setup.md) | Local setup: dependencies, Supabase, env files, the knowledge service, the job hunter, resetting the database | Anyone running the project locally |
| [architecture.md](./architecture.md) | System overview: the two products and their boundary, auth, frontend routes, backend modules, the data layer | Contributors |
| [rag-pipeline.md](./rag-pipeline.md) | How the owner's background is ingested, retrieved, reranked and cached, its consumers, the eval set, the abuse limits and the knowledge service's routes | Contributors |
| [deployment.md](./deployment.md) | Railway services, production environment variables, the knowledge service's database and first deploy, changing Railway config | Whoever deploys |
| [qa-agent.md](./qa-agent.md) | The pull request review agent: what it does and how it is run | Contributors, maintainer |
| [security.md](./security.md) | The current security model: auth, key separation, database lockdown, rate limits, the tests that enforce them, and how to report a vulnerability | Contributors |
| [job-hunter.md](./job-hunter.md) | The job hunter: the refresh pipeline, the queue and scraper worker, rescores, the per-run date range, criteria filtering, named geoIds, scoring and the database tables | Job hunter contributors |
| [linkedin-logged-out-filters.md](./linkedin-logged-out-filters.md) | Which URL filters LinkedIn's logged-out job search honours, and how results are loaded | Job hunter contributors |
| [decisions.md](./decisions.md) | Short decision records: context, decision, consequence, and the issue or pull request | Contributors |

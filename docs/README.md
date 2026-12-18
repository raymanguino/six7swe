# Docs

Engineering docs for six7swe. The repo's root `README.md` is the overview; the files here go deeper.

| Doc | What it holds | For |
|---|---|---|
| [setup.md](./setup.md) | Local setup: dependencies, Supabase, env files, the knowledge service, the job hunter, resetting the database | Anyone running the project locally |
| [architecture.md](./architecture.md) | The two products, the backend layout, data flow and boundaries | Contributors |
| [rag-pipeline.md](./rag-pipeline.md) | How the owner's background is ingested, retrieved, reranked and cached, its consumers, the eval set and the abuse limits | Contributors |
| [deployment.md](deployment.md) | Railway services, production environment variables, changing Railway config | Whoever deploys |
| [qa-agent.md](./qa-agent.md) | The pull request review agent: what it does and how it is run | Contributors, maintainer |
| [SECURITY.md](./SECURITY.md) | How to report a vulnerability, and what is in scope | Anyone |
| [security-model.md](./security-model.md) | The current security model: auth, key separation, database lockdown, rate limits, and the tests that enforce them | Contributors |
| [linkedin-logged-out-filters.md](./linkedin-logged-out-filters.md) | Which URL filters LinkedIn's logged-out job search honours | Job hunter contributors |
| [decisions.md](./decisions.md) | Short decision records: context, decision, consequence, and the issue or pull request | Contributors |

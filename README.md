# six7swe

[![CI](https://github.com/raymanguino/six7swe/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/raymanguino/six7swe/actions/workflows/ci.yml)

**A portfolio site that answers questions about my work from my own documents, and a job hunter that scores postings against them.**

- **Try it:** [ray-manguino.dev](https://ray-manguino.dev). Ask the chat a question, or paste a job description into the fit check.
- **Use it from your own AI client:** a public MCP server (a standard way for AI assistants to use outside tools) searches the same background and returns my resume. It needs no key. In Claude Code:

  ```sh
  claude mcp add --transport http ray-manguino https://mcp.ray-manguino.dev/mcp/public
  ```

I am Ray Manguino, a backend engineer working on AI systems. I built this project and run it in production.

## What it does

The chat and fit check run on the live site. The job hunter and knowledge pages need a sign-in, so their screenshots show made-up data.

### Chat and fit check

Each answer is grounded in passages retrieved from my documents: a search by meaning finds candidate passages, then a second model (a reranker) picks the best. If the reranker returns an error, the search order is used instead. The fit check shows each step as it runs and lists gaps as well as matches. [How retrieval works](docs/rag-pipeline.md)

| Chat | Fit check |
|---|---|
| ![Chat window on the portfolio site answering "What have you built with AI and LLM tooling?" with a list of systems](images/chat.webp) | ![Fit check result headed "Strong Fit - Let's Talk", matching three job requirements to specific experience](images/fitcheck-result.webp) |

### Knowledge service

This service holds the documents behind every answer. A risk scan checks each upload for things like contact details and salary. A new document it flags stays out of search until I approve it. A set of test questions runs again whenever the documents change and shows where they fall short. Repeated visitor questions are suggested for the set; I decide which to add. [Risk scan](docs/rag-pipeline.md#ingestion) and [eval set](docs/rag-pipeline.md#eval-set)

| Risk review | Eval set |
|---|---|
| ![A document held for review with three findings: a phone number, a reference's details and a past salary](images/knowledge-risk-review.webp) | ![Eval set page: the latest run marks one question as a knowledge gap, and two visitor questions are suggested for promotion](images/knowledge-eval.webp) |

### Job hunter

It searches LinkedIn's public job listings for a saved profile and scores each posting from 0 to 100, with an explanation, the matching skills and the documents used as evidence. Searches wait in a database queue for a separate background worker, the only process that runs a browser, so scraping stays away from the public API. [How the job hunter works](docs/job-hunter.md)

| Scored matches | A search in progress |
|---|---|
| ![Three scored jobs, 92 TOP, 53 MEDIUM and 27 LOW, each with an explanation, matching skills and evidence documents](images/hunter-matches.webp) | ![A profile page during a refresh, with 15 of 40 jobs fetched from LinkedIn and earlier matches listed below](images/hunter-refresh.webp) |

### LLM QA agent

An LLM reviews this repository's pull requests and posts its findings as comments. It is advisory because I measured it. Of the serious findings I checked by hand, 47% were real (67% with the latest prompt, on nine findings), against a target of 80%. It also missed both defects in a small check of what it overlooks. So its findings never block a merge, and it never approves a pull request. [The numbers and the reasoning](docs/qa-agent.md#why-it-is-advisory)

<details>
<summary>More screenshots</summary>

| Landing page | Fit check in progress | Documents |
|---|---|---|
| ![Portfolio landing page with an introduction and an About Me section](images/landing.webp) | ![Fit check form with a pasted job description and a button reading "Searching my background"](images/fitcheck-progress.webp) | ![Knowledge page listing documents that are pending, processing, held for review, failed and ready](images/knowledge-documents.webp) |

</details>

## Architecture

```mermaid
flowchart TB
  worker["Job worker<br/>headless Chrome"]
  browser["Browser<br/>React app"]
  client["Visitor's AI client"]

  api["Backend API<br/>Fastify"]
  knowledge["Knowledge service<br/>Fastify, private network"]

  subgraph supabase["Supabase"]
    auth["Auth"]
    db[("Postgres + pgvector")]
    storage["File storage"]
  end

  linkedin["LinkedIn"]
  minimax["MiniMax<br/>LLM"]
  openai["OpenAI<br/>embeddings"]
  cohere["Cohere<br/>reranking"]

  worker --> linkedin
  worker -- "claim a search,<br/>save matches" --> db
  worker --> minimax
  worker -- "retrieve" --> knowledge
  browser -- "sign in" --> auth
  browser --> api
  client -- "public MCP" --> api
  api -- "queue a search" --> db
  api --> minimax
  api -- "retrieve" --> knowledge
  knowledge -- "vector search" --> db
  knowledge --> storage
  knowledge -- "risk scan,<br/>eval answers" --> minimax
  knowledge --> openai
  knowledge --> cohere
```

More detail is in [docs/architecture.md](docs/architecture.md), and the reasons behind the main choices are in [docs/decisions.md](docs/decisions.md).

## Stack

| Area | Tools |
|---|---|
| Backend | TypeScript, Node.js, Fastify, Drizzle ORM, Zod, Puppeteer, MCP SDK |
| Frontend | React, Vite, Tailwind CSS |
| Data | Postgres with pgvector, Supabase Auth and Storage |
| AI | MiniMax (LLM), OpenAI (embeddings), Cohere (reranking) |
| Delivery | pnpm workspaces, Jest, Vitest, GitHub Actions, Railway |

## Engineering practices

- **Private by default.** A route needs a signed-in user unless it opts out. In production, the API and the worker each use a limited database role that does not own the tables. [Security model](docs/security.md)
- **Tested against a real database.** CI lints, tests and builds every pull request into main, and runs integration tests on Postgres with pgvector.
- **Infrastructure as code.** The Railway services are defined in [one TypeScript file](.railway/railway.ts), and I review a plan of each change before applying it.
- **Small pull requests.** Before opening a pull request, I run a script that checks the change fits what the AI reviewer can read. Larger work is split into stacked pull requests.

## Run it locally

You need Node.js 26, pnpm, Docker and the [Supabase CLI](https://supabase.com/docs/guides/cli).

```sh
pnpm install
supabase start                                 # local Postgres and Auth, in Docker
cp backend/.env.example backend/.env           # defaults point at the local Supabase
pnpm --filter @six7swe/backend db:migrate
pnpm dev                                       # API on http://localhost:3000
pnpm dev:frontend                              # in a second terminal: http://localhost:5173
```

The landing page alone needs only `pnpm install` and `pnpm dev:frontend`. Grounded chat answers and the fit check need a MiniMax API key and the knowledge service running with documents uploaded. The job hunter needs a sign-in user and the worker. [docs/setup.md](docs/setup.md) covers each step.

For more, see [docs/deployment.md](docs/deployment.md) and the [docs index](docs/README.md).

## License

MIT for the code ([LICENSE](LICENSE)); personal content is excluded ([NOTICE](NOTICE)).

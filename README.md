# Six7SWE - Personal Portfolio & Job Hunter

Six7SWE is a monorepo containing **two products** that share one backend
process and one AI client, plus a knowledge service that holds the owner's
background:

- **Portfolio** — a public personal site with an AI chat assistant and a fit
  assessment.
- **Job Hunter** — a signed-in tool that scrapes job postings and scores them
  against search profiles.

The two are separated by an explicit boundary: their own route namespaces (`/` vs `/job-hunt/*`) and their own frontend route groups
(`/` vs `/hunter/*`). Only the job hunter has PostgreSQL tables. They share
exactly one piece of business logic — the canonical job matcher — and one
source of background: retrieval over the documents in the knowledge service.

<p align="center">
  <img src="images/chat.webp" alt="The portfolio chat answering the example question &quot;What have you built with AI and LLM tooling?&quot;" width="75%" />
  <img src="images/fitcheck-result.webp" alt="A fit check result headed &quot;Strong Fit - Let's Talk&quot;, listing where the background matches the job description" width="75%" />
  <img src="images/hunter-matches.webp" alt="The job hunter's scored matches: a TOP, a MEDIUM and a LOW job, each with its score, explanation, matched skills and evidence documents" width="75%" />
  <img src="images/knowledge-risk-review.webp" alt="The Knowledge page holding a document for review, with three risk-scan findings: contact details, reference details and compensation" width="75%" />
</p>

## Monorepo Structure

- `backend/` - Fastify + TypeScript API for both products. The job hunter's
  tables are in Supabase (PostgreSQL) through Drizzle ORM.
- `knowledge/` - The knowledge service: the owner's resumes and supporting
  documents, with vector retrieval (pgvector) for chat, the fit check and the
  job matcher; see `docs/rag-pipeline.md`.
- `packages/knowledge-types/` - The knowledge wire contract shared by the
  backend and the knowledge service.
- `frontend/` - Vite + React + TypeScript app serving the public portfolio and
  the signed-in job-hunter.
- `api/` - [Bruno](https://www.usebruno.com/) collections with an example for
  every route of the backend and the knowledge service; see `api/README.md`.
- `docs/architecture.md` - How the two products fit together, and where the
  boundary sits.

## Prerequisites

- Node.js (LTS) and `pnpm` installed globally
- Supabase CLI for managing the local PostgreSQL instance
- Docker Desktop (the Supabase CLI runs Postgres in a container)
- (Optional) Railway account for hosting the frontend

## Portfolio (public)

The public site at `/`:

- Landing page with highlights, achievements, projects and skills
- Honest fit assessment — a first-person fit assessment for a role, grounded
  in the background documents most relevant to the job description
- Contact page with contact info and a message form
- AI chat assistant answering questions about professional background from the
  documents retrieved for each question
- A public MCP server (`POST /mcp/public` on the backend) so anyone's AI client
  can search the same background and fetch the resume, with no key:
  `claude mcp add --transport http ray-manguino https://mcp.ray-manguino.dev/mcp/public`
  (see `docs/architecture.md`)

## Job Hunter (signed in)

The tool at `/hunter`:

- Sign in with Supabase Auth
- Create and edit search profiles (keywords, LinkedIn geo id, notes)
- Start a job refresh and watch it progress
- Review scored matches with score, band and reasoning

## Local Setup

For full local setup instructions (environment, dependencies, seeding, and dev
servers), see [docs/setup.md](docs/setup.md).

## Deployment

For Railway deployment instructions and production configuration, see
`docs/deployment.md`.

## License

MIT for the code ([LICENSE](./LICENSE)); personal content excluded ([NOTICE](./NOTICE)).

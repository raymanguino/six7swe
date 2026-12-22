# @six7swe/frontend

The React and TypeScript single-page app, built with Vite and Tailwind CSS. It holds two separate experiences.

- **Portfolio** (`/`, public): the landing page with its static content (`src/content/`), the fit check, which shows each stage as the backend streams it, the contact form, the public MCP server's connection details, and the chat assistant.
- **Job hunter** (`/hunter`, signed in with Supabase Auth):
  - search profiles (keywords, location, additional context and search filters), where a LinkedIn geoId can be given a name;
  - a refresh with a date range picked for each run (Auto by default), its progress, and the scored matches;
  - the Knowledge page (`/hunter/knowledge`, owner only): documents, risk review, a retrieval playground and the chat eval set.

The routes are in [docs/architecture.md](../docs/architecture.md#frontend). `src/utils/api.ts` is the API client; it attaches the access token.

## Run it

From the repository root, with the backend running (`pnpm dev`):

```sh
cp frontend/.env.example frontend/.env
pnpm dev:frontend    # http://localhost:5173
```

The dev server proxies `/api` to the backend. The portfolio needs no variables; the `/hunter` pages need the two `VITE_SUPABASE_*` ones, described in [`.env.example`](./.env.example) and [docs/setup.md](../docs/setup.md#5-frontend-setup).

## Test and build it

```sh
pnpm --filter @six7swe/frontend test
pnpm build:frontend
pnpm start:frontend    # preview the build locally
```

Production serves the built files with Caddy, not `vite preview`; see [docs/deployment.md](../docs/deployment.md#2-frontend-service).

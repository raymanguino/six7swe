/**
 * Railway infrastructure for six7swe, production environment.
 *
 * Railway does not read this file during deploys. A change here reaches Railway only through
 * `railway config plan` followed by `railway config apply`, run by hand (see docs/deployment.md,
 * "Changing Railway config"). An apply is declarative: a service, variable or custom domain
 * missing from this file is deleted, so check the plan for destructive entries before applying.
 *
 * Every service builds from the repository root (Root Directory `/`). The frontend and the
 * knowledge service build with Railpack, and their commands `cd` into the package. The backend
 * builds from `backend/Dockerfile`, whose build context is that same root.
 * Secrets are never written here: `preserve()` keeps the value already set in Railway.
 * A secret several services use is set once, on the backend, and the other services reference
 * it (`backend.env.*`, #256). See docs/deployment.md, "Variable sources and references".
 */
import { defineRailway, github, preserve, project, service } from 'railway/iac';

const repo = github('raymanguino/six7swe', { branch: 'main', checkSuites: false });

const restartPolicy = {
  restartPolicyType: 'ON_FAILURE',
  restartPolicyMaxRetries: 10,
} as const;

// The backend image, which the backend and the scraper worker both run. The Dockerfile's runtime
// stage installs Chrome's shared libraries, so the image that is built is the image that runs.
const backendImage = {
  builder: 'DOCKERFILE' as const,
  dockerfilePath: 'backend/Dockerfile',
  // The backend, the shared package it builds, and the root files the Dockerfile copies.
  watchPatterns: [
    '/backend/**',
    '/packages/knowledge-types/**',
    '/.dockerignore',
    '/package.json',
    '/pnpm-lock.yaml',
    '/pnpm-workspace.yaml',
    '/tsconfig.base.json',
  ],
};

// The knowledge service's private address, for its two callers. Not a reference: no knowledge
// service variable holds the whole URL, and the SDK cannot compose one.
const knowledgeUrl = 'http://six7sweknowledge.railway.internal:3100';

export default defineRailway(() => {
  const frontend = service('@six7swe/frontend', {
    source: repo,
    // Railpack runs `pnpm install` at the workspace root before the build command.
    build: {
      builder: 'RAILPACK',
      buildCommand: 'cd frontend && pnpm build',
      // The frontend plus the root files the build reads: Railpack installs from the workspace
      // root, and frontend/tsconfig.json extends tsconfig.base.json. The chat example pool is
      // compiled from the shared package's source (#205).
      watchPatterns: [
        '/frontend/**',
        '/packages/knowledge-types/src/chatExamples.ts',
        '/package.json',
        '/pnpm-lock.yaml',
        '/pnpm-workspace.yaml',
        '/tsconfig.base.json',
      ],
    },
    // No start command: with `RAILPACK_SPA_OUTPUT_DIR` set, Railpack serves that directory
    // with Caddy (SPA fallback to index.html, listening on $PORT) in a runtime image that holds
    // only the built files. A start command would switch Railpack back to a Node image.
    deploy: { ...restartPolicy },
    replicas: { 'us-east4-eqdc4a': 1 },
    // Caddy listens on $PORT. It is pinned so the domains can name the port. The Railway-generated
    // domain is declared too: an apply is declarative, and an undeclared one could be dropped or
    // left pointing at the old port 4173. Check `railway config plan` for its exact key.
    domains: [{ domain: 'ray-manguino.dev', port: 8080 }],
    networking: { serviceDomains: { 'six7swe.up.railway.app': { port: 8080 } } },
    env: {
      PORT: '8080',
      RAILPACK_SPA_OUTPUT_DIR: 'frontend/dist',
      VITE_API_URL: preserve(),
      VITE_SUPABASE_URL: preserve(),
      VITE_SUPABASE_ANON_KEY: preserve(),
    },
  });

  const backend = service('@six7swe/backend', {
    source: repo,
    // The Dockerfile's runtime stage installs Chrome's shared libraries, so the image that is
    // built is the image that runs (docs/deployment.md, "Chrome for the job scraper"). Railway runs a
    // Dockerfile service's start command in exec form, without a shell, so neither command uses
    // `cd` or `&&`; the image's working directory is already /app/backend. `db:deploy` is a
    // package script, and pnpm runs scripts in a shell.
    build: backendImage,
    // `env -u` removes the table owner's DATABASE_MIGRATION_URL and the worker role's
    // DATABASE_WORKER_URL (both for the pre-deploy only) before pnpm starts, so the server never
    // holds them (it launches no Chrome). Exec form splits on spaces, and `env` is in
    // the image (coreutils).
    start: 'env -u DATABASE_MIGRATION_URL -u DATABASE_WORKER_URL pnpm start',
    // `db:deploy` migrates, then secures: a table a migration creates starts with the default
    // Supabase grants, so `db:secure` must run after it (docs/security.md).
    preDeploy: 'pnpm db:deploy',
    deploy: { ...restartPolicy },
    replicas: { 'us-west2': 1 },
    // The public MCP server (#206) is the backend's /mcp/public, on its own custom domain. The
    // Railway-generated domain is declared too: an apply is declarative, and an undeclared one
    // could be dropped. Both target the pinned PORT below. Read `railway config plan` before
    // applying.
    domains: [{ domain: 'mcp.ray-manguino.dev', port: 3000 }],
    networking: {
      privateNetworkEndpoint: 'six7swebackend',
      serviceDomains: { 'six7swe-backend.up.railway.app': { port: 3000 } },
    },
    env: {
      // Pinned: it arms the production-only startup checks (the runtime role owns nothing, no
      // AUTH_DEV_BYPASS).
      NODE_ENV: 'production',
      // Pinned (the server listens on $PORT) so the domains above can name the port: a domain
      // that targets a port the server does not listen on answers 502.
      PORT: '3000',
      // The runtime role (#242): reads and writes the job hunter's rows and owns no table.
      // `db:secure` creates the role from this URL's user and password (Supabase pooler user
      // `six7swe_app.<project-ref>`). `DATABASE_URL` stays on its current value until the deploy of
      // the new code (docs/deployment.md, "Database roles", step 4); add `DATABASE_MIGRATION_URL` before
      // the apply.
      DATABASE_URL: preserve(),
      // The table owner (`postgres.<project-ref>`), for the pre-deploy command only. The start
      // command removes it from the server's environment.
      DATABASE_MIGRATION_URL: preserve(),
      // The worker role's URL (#243), here so the pre-deploy's `db:secure` provisions its role.
      // The only copy: the job-worker's DATABASE_URL references it.
      DATABASE_WORKER_URL: preserve(),
      // The only copies of the MiniMax keys: the job-worker and the knowledge service reference
      // them.
      MINIMAX_API_KEY: preserve(),
      MINIMAX_API_KEY_SECONDARY: preserve(),
      RESEND_API_KEY: preserve(),
      RESEND_FROM_EMAIL: preserve(),
      RESEND_FROM_NAME: preserve(),
      // The only copy: the knowledge service references it.
      SUPABASE_URL: preserve(),
      // Where contact form messages go (#213: it was the portfolio profile's email). Unset, the
      // form answers 503. Set it in Railway before the first apply of this file.
      CONTACT_TO_EMAIL: preserve(),
      // Comma-separated browser origins allowed by CORS (the frontend domains declared above; not
      // secret, so a literal rather than preserve()). Required in production: the backend
      // refuses to start without it.
      CORS_ORIGINS: 'https://ray-manguino.dev,https://six7swe.up.railway.app',
      // The knowledge service's private address, one variable for both clients: retrieval (chat,
      // fitcheck, /resume and the job hunter, the only source of background) and the owner proxy
      // below. The retrieval key is the KNOWLEDGE_SERVICE_KEY the knowledge service checks, here
      // its only copy: the job-worker and the knowledge service reference it. The backend refuses
      // to start in production without both.
      KNOWLEDGE_URL: knowledgeUrl,
      KNOWLEDGE_SERVICE_KEY: preserve(),
      // Chunks retrieved per chat question. Chosen from the #84 chat eval (10 seed questions:
      // stuffed mean 8.50 vs retrieved 9.20 at k=10; the default of 6 did not match stuffed).
      // The service caps it at MAX_RETRIEVE_K (20).
      KNOWLEDGE_RETRIEVE_K: '10',
      // The knowledge owner proxy (/knowledge/*): the backend checks the owner's JWT, then
      // calls the knowledge service over the private network with its owner key. OWNER_AUTH_ID is
      // the only copy; the job-worker and the knowledge service reference it.
      OWNER_AUTH_ID: preserve(),
      // The only copy: the knowledge service references it.
      KNOWLEDGE_OWNER_KEY: preserve(),
    },
  });

  // The scraper worker (#243, `backend/src/worker.ts`): only the variables scraping and scoring
  // need (it refuses to start with the forbidden ones in config/worker.ts), no pre-deploy, no
  // domain. Exactly one replica: its schedule assumes no second worker. A reference reaches it
  // under the name declared here, so referencing a forbidden variable fails that check too.
  const jobWorker = service('@six7swe/job-worker', {
    source: repo,
    build: backendImage,
    // node itself, not `pnpm start:worker`: exec form makes it PID 1, so Railway's SIGTERM reaches
    // the worker's shutdown handler directly. The image's working directory is /app/backend.
    start: 'node dist/worker.js',
    // Seconds between SIGTERM and SIGKILL: the worker waits up to 20 s for the run in progress,
    // then fails it (WORKER_SHUTDOWN_GRACE_MS in backend/src/config/worker.ts).
    deploy: { ...restartPolicy, drainingSeconds: 30 },
    replicas: { 'us-west2': 1 },
    env: {
      NODE_ENV: 'production',
      // The worker role: a reference to the backend's DATABASE_WORKER_URL.
      DATABASE_URL: backend.env.DATABASE_WORKER_URL,
      // References to the backend's values, like every variable below but KNOWLEDGE_URL and the
      // refresh schedule.
      MINIMAX_API_KEY: backend.env.MINIMAX_API_KEY,
      MINIMAX_API_KEY_SECONDARY: backend.env.MINIMAX_API_KEY_SECONDARY,
      // Scoring retrieves the owner's background (services/jobHunt/knowledgeSource.ts). OWNER_AUTH_ID
      // (a user id, not a credential) decides which profiles are scored against it.
      KNOWLEDGE_URL: knowledgeUrl,
      KNOWLEDGE_SERVICE_KEY: backend.env.KNOWLEDGE_SERVICE_KEY,
      OWNER_AUTH_ID: backend.env.OWNER_AUTH_ID,
      // Comma-separated search profile ids refreshed on schedule; empty, the worker runs only the
      // refreshes users queue through the API.
      JOB_REFRESH_PROFILE_IDS: preserve(),
      // Hours between a profile's scheduled refreshes; declared so an apply keeps it (not secret).
      JOB_REFRESH_INTERVAL_HOURS: '24',
      // Extra LinkedIn result batches after the first page (10 jobs each): 24 reads up to about
      // 250 jobs a run, the most config/linkedinSearch.ts allows. Each job is a scoring call.
      LINKEDIN_MAX_EXTRA_BATCHES: '24',
    },
  });

  const knowledge = service('@six7swe/knowledge', {
    source: repo,
    // A plain Node service, so Railpack is enough. It runs `pnpm install` at the workspace root
    // before the build command.
    build: {
      builder: 'RAILPACK',
      buildCommand: 'cd knowledge && pnpm build',
      // The service, the shared contract package its build compiles first, and the root files
      // its build reads: Railpack installs from the workspace root, and knowledge/tsconfig.json
      // extends tsconfig.base.json.
      watchPatterns: [
        '/knowledge/**',
        '/packages/knowledge-types/**',
        '/package.json',
        '/pnpm-lock.yaml',
        '/pnpm-workspace.yaml',
        '/tsconfig.base.json',
      ],
    },
    // Railpack runs the start command in a shell, so `cd … &&` works.
    start: 'cd knowledge && pnpm start',
    // Applies the migrations with the migrator `pnpm build` compiled to dist/db/migrate.js, so
    // it needs only runtime dependencies. Railway documents shell execution for Railpack start
    // commands but not for pre-deploy commands, so this one avoids `cd … &&`: `--filter` runs
    // the package script from knowledge/, and pnpm runs scripts in a shell.
    preDeploy: 'pnpm --filter @six7swe/knowledge db:migrate:prod',
    healthcheck: '/health',
    deploy: { ...restartPolicy },
    // Same region as the backend, its main caller over the private network.
    replicas: { 'us-west2': 1 },
    // Private networking only (six7sweknowledge.railway.internal); the backends call it there.
    // The owner's Knowledge page goes through the backend's /knowledge/* proxy, and the public
    // MCP server is the backend's /mcp/public (#205, on mcp.ray-manguino.dev, #206), so this
    // service never needs a public domain.
    networking: { privateNetworkEndpoint: 'six7sweknowledge' },
    // Only the variables the service requires. Optional ones (EMBEDDER, EMBEDDING_MODEL,
    // FILE_STORE, STORAGE_BUCKET, MAX_UPLOAD_BYTES, RESUME_INGESTION_ON_BOOT, ...) are left
    // out: their defaults are right for production, and an apply deletes any variable missing
    // here, so listing one would only invite setting it.
    env: {
      NODE_ENV: 'production',
      // Pinned (the service's own default), like the backend's PORT: private-network callers
      // need a known port, http://six7sweknowledge.railway.internal:3100.
      PORT: '3100',
      // Railway's private network is IPv6-only in environments created before 16 October
      // 2025, so listen on `::`, which accepts IPv6 and IPv4. It is also the code's default;
      // it is pinned here so a change to that default cannot break the private network.
      HOST: '::',
      DATABASE_URL: preserve(),
      // References to the backend's values (the only copies), like OWNER_AUTH_ID, SUPABASE_URL and
      // the MiniMax keys below.
      KNOWLEDGE_SERVICE_KEY: backend.env.KNOWLEDGE_SERVICE_KEY,
      KNOWLEDGE_OWNER_KEY: backend.env.KNOWLEDGE_OWNER_KEY,
      // Bearer token for the /mcp adapter; unset disables /mcp.
      KNOWLEDGE_MCP_KEY: preserve(),
      OWNER_AUTH_ID: backend.env.OWNER_AUTH_ID,
      // Embeddings only (EMBEDDER defaults to openai). The risk scan and eval use MiniMax below.
      OPENAI_API_KEY: preserve(),
      SUPABASE_URL: backend.env.SUPABASE_URL,
      SUPABASE_SECRET_KEY: preserve(),
      // The model that answers each chat eval question in a run (#85), from the retrieved
      // chunks. `none` records retrieval only. A run is the 10 active questions, once per corpus
      // change or on the owner's request. Uses the same MiniMax keys.
      EVAL_ANSWERER: 'minimax',
      // The model pass of the risk scan every upload goes through before it is searchable
      // (#212). Unset, it is `minimax` whenever MINIMAX_API_KEY is set, and production refuses
      // `none`; named here so the choice is explicit. RISK_SCAN_MODEL overrides MiniMax-M3.
      RISK_SCANNER: 'minimax',
      // The service refuses to boot with RISK_SCANNER=minimax and no MINIMAX_API_KEY. The
      // secondary key is optional: it is tried once when MiniMax answers 429.
      MINIMAX_API_KEY: backend.env.MINIMAX_API_KEY,
      MINIMAX_API_KEY_SECONDARY: backend.env.MINIMAX_API_KEY_SECONDARY,
      // Cohere Rerank, the optional rerank stage of retrieval (#218). The service refuses to boot
      // with RERANKER=cohere and no COHERE_API_KEY, so the key must have a value in Railway
      // before this is applied. RERANK_MODEL and RERANK_CANDIDATES are left out: their defaults
      // are right for production.
      RERANKER: 'cohere',
      COHERE_API_KEY: preserve(),
    },
  });

  const definition = {
    // This file owns every variable on these services. The CLI (5.74) reads this option but the
    // SDK's types (railway 3.17) do not declare it yet, so it is passed as a variable rather than
    // an object literal, which skips the excess-property check.
    variables: { managed: true },
    resources: [frontend, backend, jobWorker, knowledge],
  };
  return project('six7swe', definition);
});

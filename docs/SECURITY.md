# Security policy

## Reporting a vulnerability

Report a vulnerability privately. Do not open a public issue.

- Use GitHub private vulnerability reporting: the **Report a vulnerability** button on the
  repository's [Security tab](https://github.com/raymanguino/six7swe/security/advisories/new).
- Or send a message through the contact form on the landing page, and say it is a security report.
  Do not put exploit details or credentials in the form; the reply will arrange a private channel.

Include what you found, the URL or endpoint, the steps to reproduce it, and what an attacker gains.

## In scope

- The backend API (`backend/`), including its auth, the `/knowledge/*` owner proxy and the job hunter.
- The knowledge service (`knowledge/`).
- The public MCP endpoint (`POST /mcp/public`).
- The database access rules applied by `db:secure`.

## Out of scope

- Findings that need a leaked credential or a compromised machine to start with.
- Volumetric denial of service.
- Third-party services (Supabase, Railway, Resend) themselves; report those to the provider.

## How the system is protected

[`docs/security-model.md`](./security-model.md) describes the current security model and the tests that
enforce it.

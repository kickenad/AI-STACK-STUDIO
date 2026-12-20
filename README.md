<div align="center">

<img src="assets/logo.png" alt="Rajibs logo" width="128" height="128" />

# RAJIB'S AI STACK

Developer infrastructure workspace for discovering verified free AI APIs, testing multi-provider failover stacks, modeling token costs, and generating editable layered architecture diagrams.

</div>

Live app: https://stack.rajibsai.com

## Features

- Provider directory of curated free AI API providers with live health probes.
- Stack builder with multi-provider failover testing.
- Layer studio: Gemini-generated layered SVG diagrams and cutout images.
- Config exporters (OpenAI SDK, Python rotator, Claude Code, Cursor, `.env` template).
- Plans and billing (Paddle), support tickets, admin console with audit logs, and self-serve data export / account deletion.

## Tech stack

React 19 + Vite + Tailwind CSS frontend, Express + TypeScript server, Firebase Authentication and Cloud Firestore, local SQLite (`better-sqlite3`) for billing, usage and admin data, and the Google GenAI SDK.

## Getting started

```bash
bun install
cp .env.example .env   # then fill in the values
bun run dev           # http://localhost:3000
```

Other scripts: `bun run build`, `bun run start`, `bun run test`, `bun run lint`.

### Environment variables

See [`.env.example`](.env.example). Never commit a real `.env` file.

| Variable | Purpose |
| --- | --- |
| `GEMINI_API_KEY` | Server-side Gemini calls for diagram and image generation |
| `APP_URL` | Public URL of the deployed app |
| `DATABASE_PATH` | SQLite file location (mount a persistent volume in production) |
| `BILLING_ENV` | `sandbox` or `production` |
| `ALLOW_EPHEMERAL_SQLITE` | Acknowledge running without a persistent volume in dev/preview |
| `BOOTSTRAP_ADMIN_EMAIL` | Verified email allowed to bootstrap the first `super_admin` |
| `PADDLE_API_KEY`, `PADDLE_WEBHOOK_SECRET`, `PADDLE_ENV` | Paddle Billing credentials and mode |
| `OPENAI_API_KEY`, `OPENAI_BASE_URL` | Platform-managed OpenAI credentials (server-side only; use Secret Manager in production) |
| `GCP_KMS_KEY_NAME`, `CREDENTIAL_MASTER_KEY` | KMS-backed envelope encryption for customer BYOK keys (master key is a non-production fallback) |

## OpenAI integration

AI Stack Studio supports two OpenAI credential modes: platform-managed (controlled demos) and customer-owned BYOK (KMS envelope-encrypted, tenant/project-bound, never returned to clients). Platform-funded and BYOK usage are metered separately.

- [Architecture](docs/openai-integration-architecture.md)
- [Security model](docs/openai-security-model.md)
- [BYOK guide](docs/openai-byok-guide.md)
- [Platform-managed usage](docs/openai-platform-managed-usage.md)
- [Failover behavior](docs/openai-failover-behavior.md)
- [Partner evidence](docs/openai-partner-evidence.md)

## Support

Questions or issues: [support@rajibsai.com](mailto:support@rajibsai.com)

## License

[MIT](LICENSE) © 2026 Rajibs

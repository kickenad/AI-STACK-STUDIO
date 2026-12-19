# AI Stack Studio — OpenAI Integration Architecture

**Service:** AI Stack Studio (`ai-stack-studio`)
**Production URL:** https://stack.rajibsai.com
**Branch:** `feat/openai-integration`
**Last Verified:** 2026-12-20

---

## 1. System Architecture Diagram

```mermaid
flowchart LR
  subgraph Client["Browser Client (React 19 + Vite)"]
    UI["OpenAI Integration Workspace\n(10 Phase 6 Screens + Support Demo)"]
    Auth["Firebase Auth ID Token"]
  end

  subgraph CloudRun["Google Cloud Run (asia-southeast1 · ai-stack-studio)"]
    API["Express API\nserver/providers/routes.ts"]
    MW["Firebase Admin Auth\n+ Plan Entitlements\n+ SlidingWindowLimiter"]
    GW["AIProviderGateway\nserver/providers/gateway.ts\n(Timeouts · Retries · Circuit Breaker · Fallback)"]
    Cred["Credential Resolver\nserver/providers/credentials.ts\nresolveCredential()"]
    Adapter["OpenAIProviderAdapter\nserver/providers/openai.ts\n(/v1/responses & /v1/chat/completions)"]
    Demo["Customer Support Demo\nserver/providers/supportDemo.ts\n(Static Approved KB + Prompt-Injection Guard)"]
  end

  subgraph GCP["Google Cloud Platform (Private Infrastructure)"]
    PG[("Cloud SQL PostgreSQL 16\nai-stack-studio-pg\n(Private Unix Socket · 16 Tables)")]
    KMS["Google Cloud KMS\nbyok-credentials-kek\n(AES-256-GCM Envelope KEK)"]
    SM["GCP Secret Manager\nopenai-api-key\n(Platform-Managed Key)"]
  end

  OAI["OpenAI API\nhttps://api.openai.com/v1"]

  UI -->|HTTPS + Bearer ID Token| API
  UI -->|Public POST /api/demo/support| Demo
  API --> MW --> GW
  Demo --> GW
  GW --> Cred
  Cred -->|PLATFORM_MANAGED| SM
  Cred -->|CUSTOMER_BYOK ciphertext| PG
  Cred -->|Wrap / Unwrap DEK| KMS
  GW --> Adapter -->|HTTPS + X-Client-Request-Id| OAI
  GW -->|Usage Events + Atomic Reservations| PG
```

---

## 2. Core Components

| Layer | Source File(s) | Responsibility |
| --- | --- | --- |
| **Provider Adapter** | `server/providers/openai.ts`, `server/providers/openaiModels.ts`, `server/providers/types.ts` | Official OpenAI `POST /v1/responses` (primary) and `POST /v1/chat/completions` (fallback style), `GET /v1/models` validation, maintained model capability registry, `AbortController` timeouts, `Retry-After` parsing, token usage extraction, cost estimation, and structured error mapping. |
| **Credential Service** | `server/providers/credentials.ts`, `server/providers/kms.ts`, `server/providers/redaction.ts` | Explicit `resolveCredential(tenantId, projectId, provider, credentialMode)`, Cloud KMS AES-256-GCM envelope encryption with AAD bound to `tenantId:userId:projectId:provider`, key rotation/revocation, and secret redaction. |
| **AI Provider Gateway** | `server/providers/gateway.ts` | Provider-independent execution contract, tenant-aware auth, atomic platform quota reservation, bounded retries, per-model circuit breaker, compatible fallback routing without funding-source switching, and usage event persistence. |
| **API Routes** | `server/providers/routes.ts` | Authenticated OpenAI provider endpoints, project configuration persistence, rate limiting, billing maintenance enforcement, admin audit logging, and public `POST /api/demo/support`. |
| **Persistence** | `src/db/schema.ts`, `src/db/migrations/001_base_schema.sql`, `src/db/migrations/002_openai_provider_integration.sql`, `server/store.ts` | Additive PostgreSQL (and SQLite local/test) tables: `provider_connections`, `provider_usage_events`, `provider_configurations`, and `platform_ai_reservations`. |
| **Frontend Workspace** | `src/components/OpenAIWorkspaceView.tsx`, `src/lib/openaiExporters.ts`, `src/App.tsx`, `src/components/StorefrontViews.tsx` | All 10 Phase 6 OpenAI integration screens plus Phase 7 Customer Support Demo, accessible from sidebar, header, Overview hero, and deep links (`#openai/<screen>`). |

---

## 3. HTTP API Surface

All `/api/providers/openai/*` and `/api/projects/:projectId/providers*` routes require a verified Firebase ID token (`Authorization: Bearer <token>`), enforce per-plan burst rate limits, and redact secrets from all responses and errors.

| Method | Endpoint | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/providers/openai/models` | Firebase Auth | Returns maintained OpenAI model registry with capability, context, output, pricing, and compatible fallback metadata. |
| `POST` | `/api/providers/openai/connect` | Firebase Auth | Validates a customer BYOK API key against OpenAI, encrypts via Cloud KMS envelope encryption, and stores metadata only. |
| `POST` | `/api/providers/openai/validate` | Firebase Auth | Live server-side connectivity & key validation against `GET /v1/models`; updates `last_validated_at` and status. |
| `DELETE` | `/api/providers/openai/connection` | Firebase Auth | Revokes or deletes the tenant/project BYOK credential and writes an immutable audit log entry. |
| `POST` | `/api/providers/openai/test` | Firebase Auth | Executes a live OpenAI text generation call through `AIProviderGateway` (API Playground) with full telemetry. |
| `GET` | `/api/providers/openai/usage` | Firebase Auth | Returns strictly separated `platformManaged` vs. `customerByok` usage summaries and recent execution records. |
| `GET` | `/api/projects/:projectId/providers` | Firebase Auth | Returns project entitlements, platform availability, masked BYOK connection metadata, saved configs, and usage summary. |
| `POST` | `/api/projects/:projectId/providers/configurations` | Firebase Auth | Saves/updates primary & fallback model configuration (enforces plan config limits; stores zero secrets). |
| `DELETE` | `/api/projects/:projectId/providers/configurations/:configId` | Firebase Auth | Deletes a saved project configuration. |
| `POST` | `/api/demo/support` | Public (IP rate-limited) | Phase 7 Customer Support Demonstration using approved static documentation and `PLATFORM_MANAGED` OpenAI. |

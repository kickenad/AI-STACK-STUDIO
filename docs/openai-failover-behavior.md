# AI Stack Studio — OpenAI Failover, Retries & Circuit Breaker Behavior

**Code References:** `server/providers/gateway.ts`, `server/providers/openai.ts`, `server/providers/openaiModels.ts`

---

## 1. Execution Pipeline in `AIProviderGateway`

Every OpenAI generation request flows through `AIProviderGateway.generate()`:
1. **Model Registry Validation:** Verifies `model` exists in `OPENAI_MODEL_REGISTRY` and supports text generation (`MODEL_NOT_FOUND` / `MODEL_INCOMPATIBLE` rejected immediately with HTTP `400`, zero retries).
2. **Credential Resolution:** Calls `resolveCredential(tenantId, projectId, 'openai', credentialMode)` once for the requested funding source.
3. **Platform Quota Reservation:** If `credentialMode === 'PLATFORM_MANAGED'` (and not public visitor demo), atomically reserves daily/monthly platform quota.
4. **Primary Attempt with Bounded Retries:** Calls `executeWithRetries()` against the primary model.
5. **Fallback Routing (Optional):** If primary fails with a transient/retryable error or an open circuit breaker, AND `fallbackEnabled === true` with a compatible `fallbackModel`, executes on the fallback model using the **exact same resolved credential**.
6. **Usage Recording:** Persists a `provider_usage_events` row recording the **actual model used**, `fallback_used` flag, token counts, latency, status, error code, and `request_id`.

---

## 2. Retry Classification & Bounds

`server/providers/openai.ts` classifies every upstream HTTP status and network failure into a structured `ProviderError` with an explicit `retryable: boolean`:

| Condition | Error Code | HTTP Status | Retryable? | Behavior |
| --- | --- | --- | --- | --- |
| Invalid API key | `INVALID_API_KEY` | 401 | **No** | Fails immediately; zero retries; zero fallback. |
| Expired / revoked key | `EXPIRED_OR_REVOKED_KEY` | 401 | **No** | Fails immediately; zero retries; zero fallback. |
| Model not found / incompatible | `MODEL_NOT_FOUND` / `MODEL_INCOMPATIBLE` | 400 / 404 | **No** | Fails immediately; zero retries. |
| Malformed request | `INVALID_REQUEST` | 400 | **No** | Fails immediately; zero retries. |
| Upstream rate limit | `RATE_LIMITED` | 429 | **Yes** | Honors `Retry-After` header (bounded) + exponential backoff, then eligible for fallback. |
| Request timeout | `TIMEOUT` | 504 | **Yes** | Triggered by `AbortController` timer; bounded retry, then eligible for fallback. |
| Upstream 5xx / network error | `PROVIDER_UNAVAILABLE` | 502 | **Yes** | Bounded retry with exponential backoff, then eligible for fallback. |

- Default retry budget: `maxRetries = 2` (up to 3 total attempts per model), with capped exponential backoff (`baseBackoffMs * 2^attempt`).
- Non-retryable errors (authentication, authorization, invalid input, incompatible model) **never** loop and **never** trigger fallback.

---

## 3. Circuit Breaker (`ProviderCircuitBreaker`)

- Tracked per `(provider, model)` key.
- Default configuration: `failureThreshold = 3` consecutive transient failures opens the circuit for `cooldownMs = 30_000` ms.
- While open, requests skip the unhealthy primary model immediately (preventing cascading latency) and either route directly to the configured compatible fallback model or return `503 CIRCUIT_OPEN`.
- A successful call resets consecutive failure counts and closes the circuit.

---

## 4. Funding-Source Preservation Guarantee

Fallback routing operates strictly at the **model layer** within the caller's authorized `credentialMode`:
- `CUSTOMER_BYOK` primary -> `CUSTOMER_BYOK` fallback only.
- `PLATFORM_MANAGED` primary -> `PLATFORM_MANAGED` fallback only.
- Verified by automated security test #15 in `tests/openai-integration.test.ts`.

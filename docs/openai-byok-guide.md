# AI Stack Studio — Customer-Owned OpenAI (BYOK) Guide

**Audience:** Engineering teams connecting their own OpenAI API keys to AI Stack Studio.
**Live Workspace:** https://stack.rajibsai.com/#openai/connections

---

## 1. How Customer-Owned BYOK Works

When you select **Customer-Owned BYOK (`CUSTOMER_BYOK`)**:
- Requests execute through AI Stack Studio's server-side `AIProviderGateway` using your project's encrypted OpenAI API key.
- Token consumption is billed directly to your OpenAI organization.
- BYOK requests are recorded in a separate `CUSTOMER_BYOK` usage ledger and **never** consume AI Stack Studio's platform-funded daily quota or monthly USD cap.
- If your BYOK key is invalid, expired, revoked, or rate-limited, AI Stack Studio returns an honest structured error and **never** silently switches to platform-managed credentials.

---

## 2. Step-by-Step Setup in the Workspace

1. **Sign in with Google** on https://stack.rajibsai.com.
2. Open **OpenAI Workspace** (from the sidebar, top header **OpenAI** button, or Overview hero).
3. Enter your **Project ID** (2–64 alphanumeric, dash, or underscore characters, e.g., `default-project`).
4. Go to **Screen 2 — Connect OpenAI**:
   - Paste an OpenAI project API key (`sk-proj-...`).
   - Click **Validate & Encrypt Key**.
   - The backend validates the key against `GET https://api.openai.com/v1/models`, encrypts it using Cloud KMS AES-256-GCM envelope encryption, persists only the ciphertext + masked metadata (`sk-...****xxxx`), and clears the browser input immediately.
5. Go to **Screen 3 — Credential Mode** and confirm **Customer-Owned BYOK** is active.
6. Go to **Screen 4 — Model Config** and **Screen 7 — Primary / Fallback** to choose your primary OpenAI model (e.g., `gpt-4.1-mini`), compatible fallback model (e.g., `gpt-4o-mini`), temperature, and max output tokens, then click **Save Configuration to Project**.
7. Go to **Screen 5 — Validation** at any time to run live connectivity checks and inspect `checkedAt`, latency, and error codes.
8. Go to **Screen 6 — API Playground** to execute live OpenAI requests and view token usage, estimated USD cost, latency, and correlation IDs.
9. Go to **Screen 8 — Usage Dashboard** to audit BYOK usage separately from Platform-Managed usage.
10. Go to **Screen 10 — SDK & .env Exports** to copy TypeScript (Responses API), Python (`openai` SDK), or `.env` templates using `process.env.OPENAI_API_KEY` placeholders.

---

## 3. Credential Rotation & Revocation

- **Rotate Key:** Submitting a new key in **Screen 2 — Connect OpenAI** for an existing `projectId` validates the new key first, then atomically replaces the encrypted ciphertext, fingerprint, `key_last4`, and KMS key version. Existing project limits do not block rotation of an already-connected project.
- **Revoke / Delete Key:** Clicking **Revoke & Delete** in **Screen 1** or **Screen 2** calls `DELETE /api/providers/openai/connection`, removes the encrypted credential row, and writes an audit log entry.

---

## 4. Plan Project & Configuration Limits

| Plan | BYOK Enabled | Max OpenAI BYOK Projects | Max Saved OpenAI Configs | SDK Exports |
| --- | --- | --- | --- | --- |
| **Free** | Yes | 1 | 2 | Basic |
| **Pro** | Yes | 10 | 25 | Advanced |
| **Team** | Yes | 50 | 200 | Advanced |

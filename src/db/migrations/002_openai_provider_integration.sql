-- Migration 002: Additive OpenAI Provider Integration Tables (PostgreSQL)
-- Safe to apply online; no existing tables are modified or dropped.

CREATE TABLE IF NOT EXISTS provider_connections (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  credential_mode TEXT NOT NULL CHECK (credential_mode IN ('PLATFORM_MANAGED', 'CUSTOMER_BYOK')),
  encrypted_secret TEXT NOT NULL,
  encryption_key_version TEXT NOT NULL,
  key_last4 TEXT NOT NULL DEFAULT '',
  key_fingerprint TEXT NOT NULL DEFAULT '',
  connection_status TEXT NOT NULL CHECK (connection_status IN ('connected', 'invalid', 'revoked', 'expired', 'unconfigured')),
  last_error_code TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_validated_at TEXT,
  revoked_at TEXT,
  UNIQUE (tenant_id, project_id, provider, credential_mode)
);

CREATE INDEX IF NOT EXISTS idx_provider_conn_tenant ON provider_connections(tenant_id, project_id);
CREATE INDEX IF NOT EXISTS idx_provider_conn_project ON provider_connections(project_id, provider, credential_mode);

CREATE TABLE IF NOT EXISTS provider_usage_events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  credential_mode TEXT NOT NULL CHECK (credential_mode IN ('PLATFORM_MANAGED', 'CUSTOMER_BYOK')),
  model TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  request_status TEXT NOT NULL CHECK (request_status IN ('success', 'error', 'rate_limited', 'timeout', 'rejected')),
  error_code TEXT NOT NULL DEFAULT '',
  estimated_cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  request_id TEXT NOT NULL,
  fallback_used INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_provider_usage_tenant_mode ON provider_usage_events(tenant_id, credential_mode, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_provider_usage_project ON provider_usage_events(tenant_id, project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS provider_configurations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT 'Default OpenAI Stack',
  credential_mode TEXT NOT NULL DEFAULT 'CUSTOMER_BYOK' CHECK (credential_mode IN ('PLATFORM_MANAGED', 'CUSTOMER_BYOK')),
  primary_provider TEXT NOT NULL DEFAULT 'openai',
  primary_model TEXT NOT NULL,
  fallback_provider TEXT NOT NULL DEFAULT 'openai',
  fallback_model TEXT NOT NULL DEFAULT '',
  fallback_enabled INTEGER NOT NULL DEFAULT 0,
  max_output_tokens INTEGER NOT NULL DEFAULT 512,
  temperature DOUBLE PRECISION NOT NULL DEFAULT 0.2,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_provider_cfg_tenant_proj ON provider_configurations(tenant_id, project_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS platform_ai_reservations (
  id TEXT PRIMARY KEY,
  uid TEXT NOT NULL,
  day_key TEXT NOT NULL,
  period_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'committed', 'released')),
  estimated_cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_platform_ai_res_uid ON platform_ai_reservations(uid, status, day_key, period_key);

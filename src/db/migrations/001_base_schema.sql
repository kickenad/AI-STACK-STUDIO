CREATE TABLE IF NOT EXISTS "admin_audit_logs" (
	"id" text PRIMARY KEY NOT NULL,
	"actor_uid" text NOT NULL,
	"actor_email" text NOT NULL,
	"action" text NOT NULL,
	"target_uid" text DEFAULT '' NOT NULL,
	"before_json" text DEFAULT '{}' NOT NULL,
	"after_json" text DEFAULT '{}' NOT NULL,
	"ip_hash" text DEFAULT '' NOT NULL,
	"created_at" text NOT NULL
);
CREATE TABLE IF NOT EXISTS "admin_roles" (
	"uid" text PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"role" text NOT NULL,
	"granted_by" text NOT NULL,
	"granted_at" text NOT NULL,
	"revoked_at" text,
	"claim_sync_status" text DEFAULT 'pending_grant' NOT NULL,
	"claim_sync_attempts" integer DEFAULT 0 NOT NULL,
	"claim_last_error" text DEFAULT '' NOT NULL,
	"claim_synced_at" text,
	"role_version" integer DEFAULT 1 NOT NULL,
	"claim_synced_role_version" integer DEFAULT 0 NOT NULL
);
CREATE TABLE IF NOT EXISTS "billing_ledger" (
	"id" text PRIMARY KEY NOT NULL,
	"uid" text NOT NULL,
	"event_type" text NOT NULL,
	"plan" text NOT NULL,
	"billing_cycle" text NOT NULL,
	"amount_cents" integer DEFAULT 0 NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"mode" text DEFAULT 'sandbox' NOT NULL,
	"reference_id" text DEFAULT '' NOT NULL,
	"created_at" text NOT NULL
);
CREATE TABLE IF NOT EXISTS "catalog_verifications" (
	"provider_id" text PRIMARY KEY NOT NULL,
	"last_checked_at" text NOT NULL,
	"http_status" integer,
	"latency_ms" integer,
	"reachability_state" text NOT NULL,
	"verified_by_uid" text NOT NULL
);
CREATE TABLE IF NOT EXISTS "migration_runs" (
	"run_id" text PRIMARY KEY NOT NULL,
	"backup_sha256" text NOT NULL,
	"phase" text NOT NULL,
	"status" text NOT NULL,
	"conflict_summary_json" text DEFAULT '{}' NOT NULL,
	"started_at" text NOT NULL,
	"updated_at" text NOT NULL,
	"completed_at" text
);
CREATE TABLE IF NOT EXISTS "platform_ai_reservations" (
	"id" text PRIMARY KEY NOT NULL,
	"uid" text NOT NULL,
	"day_key" text NOT NULL,
	"period_key" text NOT NULL,
	"status" text DEFAULT 'reserved' NOT NULL,
	"estimated_cost_usd" double precision DEFAULT 0 NOT NULL,
	"expires_at" text NOT NULL,
	"created_at" text NOT NULL
);
CREATE TABLE IF NOT EXISTS "probe_history" (
	"id" text PRIMARY KEY NOT NULL,
	"provider_id" text NOT NULL,
	"uid" text DEFAULT 'system' NOT NULL,
	"reachability_status" text NOT NULL,
	"model_availability" text NOT NULL,
	"http_status" integer,
	"latency_ms" integer,
	"error_code" text DEFAULT '' NOT NULL,
	"checked_at" text NOT NULL
);
CREATE TABLE IF NOT EXISTS "provider_configurations" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"user_id" text NOT NULL,
	"project_id" text NOT NULL,
	"name" text DEFAULT 'Default OpenAI Stack' NOT NULL,
	"credential_mode" text DEFAULT 'CUSTOMER_BYOK' NOT NULL,
	"primary_provider" text DEFAULT 'openai' NOT NULL,
	"primary_model" text NOT NULL,
	"fallback_provider" text DEFAULT 'openai' NOT NULL,
	"fallback_model" text DEFAULT '' NOT NULL,
	"fallback_enabled" integer DEFAULT 0 NOT NULL,
	"max_output_tokens" integer DEFAULT 512 NOT NULL,
	"temperature" double precision DEFAULT 0.2 NOT NULL,
	"created_at" text NOT NULL,
	"updated_at" text NOT NULL
);
CREATE TABLE IF NOT EXISTS "provider_connections" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"user_id" text NOT NULL,
	"project_id" text NOT NULL,
	"provider" text NOT NULL,
	"credential_mode" text NOT NULL,
	"encrypted_secret" text NOT NULL,
	"encryption_key_version" text NOT NULL,
	"key_last4" text DEFAULT '' NOT NULL,
	"key_fingerprint" text DEFAULT '' NOT NULL,
	"connection_status" text NOT NULL,
	"last_error_code" text DEFAULT '' NOT NULL,
	"created_at" text NOT NULL,
	"updated_at" text NOT NULL,
	"last_validated_at" text,
	"revoked_at" text
);
CREATE TABLE IF NOT EXISTS "provider_usage_events" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"user_id" text NOT NULL,
	"project_id" text NOT NULL,
	"provider" text NOT NULL,
	"credential_mode" text NOT NULL,
	"model" text NOT NULL,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"total_tokens" integer DEFAULT 0 NOT NULL,
	"request_status" text NOT NULL,
	"error_code" text DEFAULT '' NOT NULL,
	"estimated_cost_usd" double precision DEFAULT 0 NOT NULL,
	"latency_ms" integer DEFAULT 0 NOT NULL,
	"request_id" text NOT NULL,
	"fallback_used" integer DEFAULT 0 NOT NULL,
	"created_at" text NOT NULL
);
CREATE TABLE IF NOT EXISTS "quota_reservations" (
	"id" text PRIMARY KEY NOT NULL,
	"uid" text NOT NULL,
	"meter_type" text NOT NULL,
	"units" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'reserved' NOT NULL,
	"usage_applied" boolean DEFAULT false NOT NULL,
	"expires_at" text NOT NULL,
	"last_renewed_at" text,
	"resolved_at" text,
	"created_at" text NOT NULL
);
CREATE TABLE IF NOT EXISTS "schema_migrations" (
	"version" integer PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"applied_at" text NOT NULL
);
CREATE TABLE IF NOT EXISTS "subscriptions" (
	"uid" text PRIMARY KEY NOT NULL,
	"email" text DEFAULT '' NOT NULL,
	"plan" text DEFAULT 'free' NOT NULL,
	"billing_cycle" text DEFAULT 'monthly' NOT NULL,
	"status" text DEFAULT 'free' NOT NULL,
	"mode" text DEFAULT 'sandbox' NOT NULL,
	"provider" text DEFAULT 'none' NOT NULL,
	"customer_id" text DEFAULT '' NOT NULL,
	"subscription_id" text DEFAULT '' NOT NULL,
	"current_period_start" text,
	"current_period_end" text,
	"grace_period_ends_at" text,
	"cancel_at_period_end" boolean DEFAULT false NOT NULL,
	"updated_at" text NOT NULL
);
CREATE TABLE IF NOT EXISTS "support_tickets" (
	"id" text PRIMARY KEY NOT NULL,
	"uid" text NOT NULL,
	"email" text NOT NULL,
	"subject" text NOT NULL,
	"message" text NOT NULL,
	"priority" text DEFAULT 'normal' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"admin_notes" text DEFAULT '' NOT NULL,
	"created_at" text NOT NULL,
	"updated_at" text NOT NULL
);
CREATE TABLE IF NOT EXISTS "usage_meters" (
	"uid" text PRIMARY KEY NOT NULL,
	"period_key" text NOT NULL,
	"day_key" text NOT NULL,
	"diagram_generations_used" integer DEFAULT 0 NOT NULL,
	"health_probes_today" integer DEFAULT 0 NOT NULL,
	"failover_tests_today" integer DEFAULT 0 NOT NULL,
	"active_jobs" integer DEFAULT 0 NOT NULL,
	"updated_at" text NOT NULL
);
CREATE TABLE IF NOT EXISTS "webhook_events" (
	"provider" text NOT NULL,
	"event_id" text NOT NULL,
	"event_type" text NOT NULL,
	"payload_hash" text NOT NULL,
	"processed_at" text NOT NULL,
	CONSTRAINT "webhook_events_provider_event_id_pk" PRIMARY KEY("provider","event_id")
);
CREATE INDEX IF NOT EXISTS "idx_audit_created" ON "admin_audit_logs" USING btree ("created_at");CREATE INDEX IF NOT EXISTS "idx_admin_roles_email" ON "admin_roles" USING btree ("email");CREATE INDEX IF NOT EXISTS "idx_billing_ledger_uid" ON "billing_ledger" USING btree ("uid","created_at");CREATE UNIQUE INDEX IF NOT EXISTS "uq_billing_ledger_ref" ON "billing_ledger" USING btree ("reference_id","event_type") WHERE "billing_ledger"."reference_id" <> '';CREATE INDEX IF NOT EXISTS "idx_platform_ai_res_uid" ON "platform_ai_reservations" USING btree ("uid","status","day_key","period_key");CREATE INDEX IF NOT EXISTS "idx_probe_provider" ON "probe_history" USING btree ("provider_id","checked_at");CREATE INDEX IF NOT EXISTS "idx_provider_cfg_tenant_proj" ON "provider_configurations" USING btree ("tenant_id","project_id","updated_at");CREATE INDEX IF NOT EXISTS "idx_provider_conn_tenant" ON "provider_connections" USING btree ("tenant_id","project_id");CREATE INDEX IF NOT EXISTS "idx_provider_conn_project" ON "provider_connections" USING btree ("project_id","provider","credential_mode");CREATE INDEX IF NOT EXISTS "idx_provider_usage_tenant_mode" ON "provider_usage_events" USING btree ("tenant_id","credential_mode","created_at");CREATE INDEX IF NOT EXISTS "idx_provider_usage_project" ON "provider_usage_events" USING btree ("tenant_id","project_id","created_at");CREATE INDEX IF NOT EXISTS "idx_quota_res_uid" ON "quota_reservations" USING btree ("uid","status","expires_at");CREATE INDEX IF NOT EXISTS "idx_subscriptions_sub_id" ON "subscriptions" USING btree ("subscription_id");CREATE INDEX IF NOT EXISTS "idx_subscriptions_cust_id" ON "subscriptions" USING btree ("customer_id");CREATE INDEX IF NOT EXISTS "idx_tickets_uid" ON "support_tickets" USING btree ("uid","created_at");
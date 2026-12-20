CREATE TYPE "public"."provider_invocation_failure_class" AS ENUM('NONE', 'NO_PROVIDER_CONFIGURED', 'TIMEOUT', 'BUDGET_EXCEEDED', 'ALL_PROVIDERS_FAILED', 'PROVIDER_ERROR');--> statement-breakpoint
CREATE TABLE "provider_invocations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"trace_id" text,
	"need_ref" uuid,
	"provider_name" text NOT NULL,
	"prompt_length" integer NOT NULL,
	"succeeded" boolean NOT NULL,
	"failure_class" "provider_invocation_failure_class" DEFAULT 'NONE' NOT NULL,
	"cost_estimate" double precision,
	"latency_ms" integer NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "provider_invocations_trace_id_idx" ON "provider_invocations" USING btree ("trace_id");--> statement-breakpoint
CREATE INDEX "provider_invocations_occurred_at_idx" ON "provider_invocations" USING btree ("occurred_at");
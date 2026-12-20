CREATE TYPE "public"."hypothesis_materiality" AS ENUM('LOW', 'NORMAL', 'HIGH', 'CRITICAL');--> statement-breakpoint
CREATE TYPE "public"."hypothesis_status" AS ENUM('ACTIVE', 'SUPPORTED', 'CONTRADICTED', 'INVALIDATED', 'SUPERSEDED');--> statement-breakpoint
CREATE TABLE "hypotheses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"need_id" uuid NOT NULL,
	"statement" text NOT NULL,
	"status" "hypothesis_status" DEFAULT 'ACTIVE' NOT NULL,
	"confidence" numeric(4, 3) NOT NULL,
	"provenance" text NOT NULL,
	"materiality" "hypothesis_materiality" DEFAULT 'NORMAL' NOT NULL,
	"evidence_refs" uuid[] DEFAULT '{}' NOT NULL,
	"supersedes_id" uuid,
	"state_version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "hypotheses" ADD CONSTRAINT "hypotheses_need_id_needs_id_fk" FOREIGN KEY ("need_id") REFERENCES "public"."needs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hypotheses" ADD CONSTRAINT "hypotheses_supersedes_id_hypotheses_id_fk" FOREIGN KEY ("supersedes_id") REFERENCES "public"."hypotheses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "hypotheses_need_id_idx" ON "hypotheses" USING btree ("need_id");--> statement-breakpoint
CREATE INDEX "hypotheses_status_idx" ON "hypotheses" USING btree ("status");
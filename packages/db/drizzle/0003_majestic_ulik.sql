CREATE TYPE "public"."wait_condition_kind" AS ENUM('INFORMATION', 'USER_INPUT', 'AUTHORITY', 'EXTERNAL_EVENT', 'TIME', 'DEPENDENCY');--> statement-breakpoint
CREATE TABLE "wait_conditions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"need_id" uuid NOT NULL,
	"kind" "wait_condition_kind" NOT NULL,
	"description" text NOT NULL,
	"resolved" boolean DEFAULT false NOT NULL,
	"resolved_at" timestamp with time zone,
	"wake_at" timestamp with time zone,
	"dependency_ref" uuid,
	"match_event_type" text,
	"state_version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "wait_conditions" ADD CONSTRAINT "wait_conditions_need_id_needs_id_fk" FOREIGN KEY ("need_id") REFERENCES "public"."needs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "wait_conditions_need_id_idx" ON "wait_conditions" USING btree ("need_id");--> statement-breakpoint
CREATE INDEX "wait_conditions_wake_at_idx" ON "wait_conditions" USING btree ("wake_at");--> statement-breakpoint
CREATE INDEX "wait_conditions_resolved_idx" ON "wait_conditions" USING btree ("resolved");
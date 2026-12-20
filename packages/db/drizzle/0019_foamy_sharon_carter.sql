CREATE TYPE "public"."open_loop_status" AS ENUM('OPEN', 'RESOLVED', 'ESCALATED');--> statement-breakpoint
CREATE TABLE "open_loops" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"what" text NOT NULL,
	"why" text,
	"need_id" uuid,
	"goal_id" uuid,
	"project_id" uuid,
	"waiting_on" text NOT NULL,
	"expected_event" text,
	"expected_resolution" text,
	"wait_condition_id" uuid,
	"escalation_condition" text,
	"status" "open_loop_status" DEFAULT 'OPEN' NOT NULL,
	"freshness" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "open_loops" ADD CONSTRAINT "open_loops_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "open_loops" ADD CONSTRAINT "open_loops_need_id_needs_id_fk" FOREIGN KEY ("need_id") REFERENCES "public"."needs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "open_loops" ADD CONSTRAINT "open_loops_goal_id_goals_id_fk" FOREIGN KEY ("goal_id") REFERENCES "public"."goals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "open_loops" ADD CONSTRAINT "open_loops_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "open_loops" ADD CONSTRAINT "open_loops_wait_condition_id_wait_conditions_id_fk" FOREIGN KEY ("wait_condition_id") REFERENCES "public"."wait_conditions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "open_loops_workspace_id_idx" ON "open_loops" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "open_loops_need_id_idx" ON "open_loops" USING btree ("need_id");--> statement-breakpoint
CREATE INDEX "open_loops_goal_id_idx" ON "open_loops" USING btree ("goal_id");--> statement-breakpoint
CREATE INDEX "open_loops_project_id_idx" ON "open_loops" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "open_loops_status_idx" ON "open_loops" USING btree ("status");
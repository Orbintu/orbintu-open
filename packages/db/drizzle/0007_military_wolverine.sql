CREATE TABLE "project_operating_models" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"purpose" text,
	"goal_refs" uuid[] DEFAULT '{}' NOT NULL,
	"active_need_refs" uuid[] DEFAULT '{}' NOT NULL,
	"requirement_refs" uuid[] DEFAULT '{}' NOT NULL,
	"resource_refs" uuid[] DEFAULT '{}' NOT NULL,
	"people" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"important_decisions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"known_risks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"conventions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"workflows" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"current_state" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"connected_systems" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"environments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"authority_notes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"open_loops" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"evidence_refs" uuid[] DEFAULT '{}' NOT NULL,
	"state_version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_operating_models_project_id_unique" UNIQUE("project_id")
);
--> statement-breakpoint
ALTER TABLE "project_operating_models" ADD CONSTRAINT "project_operating_models_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_operating_models" ADD CONSTRAINT "project_operating_models_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "project_operating_models_workspace_id_idx" ON "project_operating_models" USING btree ("workspace_id");
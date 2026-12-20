CREATE TYPE "public"."device_resource_cloud_visibility" AS ENUM('METADATA_ONLY', 'SUMMARY_ALLOWED', 'CONTENT_ON_DEMAND', 'CLOUD_ALLOWED', 'NEVER_SEND');--> statement-breakpoint
CREATE TYPE "public"."device_resource_type" AS ENUM('REPOSITORY', 'FOLDER', 'FILE_SET', 'BROWSER', 'TERMINAL', 'GIT', 'IDE', 'LOCAL_MODEL', 'API_PROVIDER', 'APPLICATION', 'OTHER');--> statement-breakpoint
CREATE TABLE "device_resources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"device_id" text NOT NULL,
	"type" "device_resource_type" NOT NULL,
	"display_name" text NOT NULL,
	"project_refs" uuid[] DEFAULT '{}' NOT NULL,
	"capabilities" "capability_kind"[] DEFAULT '{}' NOT NULL,
	"permissions" text,
	"sensitivity" "file_sensitivity" DEFAULT 'STANDARD' NOT NULL,
	"availability" "capability_availability" DEFAULT 'AVAILABLE' NOT NULL,
	"cloud_visibility" "device_resource_cloud_visibility" DEFAULT 'NEVER_SEND' NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "device_resources" ADD CONSTRAINT "device_resources_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_resources" ADD CONSTRAINT "device_resources_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "device_resources_workspace_id_idx" ON "device_resources" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "device_resources_owner_user_id_idx" ON "device_resources" USING btree ("owner_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "device_resources_device_display_key" ON "device_resources" USING btree ("workspace_id","device_id","display_name");
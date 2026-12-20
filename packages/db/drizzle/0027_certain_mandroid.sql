ALTER TABLE "ntu_runs" ADD COLUMN "work_node_id" uuid;--> statement-breakpoint
ALTER TABLE "ntu_runs" ADD COLUMN "attempt" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "ntu_runs" ADD COLUMN "capability_ref" text;--> statement-breakpoint
ALTER TABLE "ntu_runs" ADD COLUMN "result_summary" text;--> statement-breakpoint
ALTER TABLE "ntu_runs" ADD COLUMN "error_class" text;--> statement-breakpoint
ALTER TABLE "ntu_runs" ADD CONSTRAINT "ntu_runs_work_node_id_work_nodes_id_fk" FOREIGN KEY ("work_node_id") REFERENCES "public"."work_nodes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ntu_runs_capsule_attempt_key" ON "ntu_runs" USING btree ("task_capsule_id","attempt") WHERE "ntu_runs"."capability_ref" IS NOT NULL;
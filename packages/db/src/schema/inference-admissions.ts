import { index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { users } from "./users.js";
import { workspaces } from "./workspaces.js";
import { inferenceAdmissionStatusEnum } from "./enums.js";

/**
 * BACKEND-04c (Phase 3) — the durable, cross-process capacity ledger
 * behind `@orbintu/runtime`'s `InferenceScheduler`. This is NOT another
 * job queue: `jobs` already gives durable claim/lease/retry semantics
 * for WORK; this table exists because that isn't the right shape for
 * "how many model calls are concurrently in flight for user X /
 * workspace Y / provider Z" — a question the `jobs` table cannot answer
 * (a job might be `RUNNING` for reasons that have nothing to do with an
 * active model call, and multiple concurrent model calls could
 * conceivably happen inside a single job in the future). One row here
 * represents one admitted, currently-or-formerly-active model
 * invocation slot.
 *
 * `operationId` is the idempotency key (BACKEND-01/PLATFORM-04's own
 * pattern, reused): a real UNIQUE constraint, so the same logical
 * operation admitted twice (e.g. a retried job) reuses its one real
 * admission row rather than double-counting against anyone's limit.
 *
 * Crash-safety needs no separate reaper process: every capacity COUNT
 * query in `InferenceAdmissionRepository.tryAdmit` filters
 * `status = 'ACTIVE' AND lease_expires_at > now()`, so a worker that
 * crashed mid-call stops counting against any limit automatically once
 * its lease expires — the exact same "a crashed lease is just reclaimed,
 * never permanently stuck" property `jobs.lease_until` already has.
 */
export const inferenceAdmissions = pgTable(
  "inference_admissions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    operationId: text("operation_id").notNull(),

    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    /** The canonical user this admission counts against for the per-user limit — resolved from the workspace owner at call time, not trusted from any request payload. Nullable only for the theoretical case of a workspace with no resolvable owner. */
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),

    provider: text("provider").notNull(),
    model: text("model"),

    status: inferenceAdmissionStatusEnum("status").notNull().default("ACTIVE"),
    admittedAt: timestamp("admitted_at", { withTimezone: true }).notNull().defaultNow(),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }).notNull(),
    releasedAt: timestamp("released_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("inference_admissions_operation_id_key").on(table.operationId),
    index("inference_admissions_user_active_idx").on(table.userId, table.status, table.leaseExpiresAt),
    index("inference_admissions_workspace_active_idx").on(table.workspaceId, table.status, table.leaseExpiresAt),
    index("inference_admissions_provider_active_idx").on(table.provider, table.status, table.leaseExpiresAt),
    index("inference_admissions_model_active_idx").on(table.provider, table.model, table.status, table.leaseExpiresAt),
  ],
);

export type InferenceAdmissionRow = typeof inferenceAdmissions.$inferSelect;
export type NewInferenceAdmissionRow = typeof inferenceAdmissions.$inferInsert;

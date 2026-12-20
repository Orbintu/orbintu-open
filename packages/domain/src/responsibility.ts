import { z } from "zod";
import { IdSchema, TimestampsSchema } from "./common.js";

/**
 * POR-02 — the minimum missing domain concept for an ongoing life/work
 * responsibility that is not a Project or a Task: "maintain university
 * enrollment," "run business operations," "care for a recurring
 * administrative responsibility." A Responsibility is long-lived and
 * open-ended — it never itself completes the way a Need/Requirement
 * does; it *produces* Needs over time (POR-03's SignalResolver decides
 * when a real Signal warrants a new Need under an existing
 * Responsibility) and is only ever ENDED when the person genuinely no
 * longer holds it (graduated, sold the business, ...).
 *
 * Deliberately minimal: no owner/Person field yet — `docs/PERSONAL_OPERATING_RUNTIME_BASELINE.md`
 * found no first-class, cross-Project Person entity exists in this
 * platform yet, and inventing one here would be a real, undocumented
 * expansion beyond POR-02's own "minimum missing concepts" scope, not
 * a minimal addition. `workspaceId` is the real scoping boundary this
 * platform already uses everywhere else.
 */
export const ResponsibilityStatusSchema = z.enum(["ACTIVE", "PAUSED", "ENDED"]);
export type ResponsibilityStatus = z.infer<typeof ResponsibilityStatusSchema>;

export const ResponsibilitySchema = z
  .object({
    id: IdSchema,
    workspaceId: IdSchema,
    title: z.string().min(1),
    description: z.string().optional(),
    status: ResponsibilityStatusSchema,
    /** Optional real link to a supporting Goal — a Responsibility need not serve one, but often does ("maintain university enrollment" serves "earn my degree"). */
    goalRef: IdSchema.optional(),
    ...TimestampsSchema.shape,
  })
  .strict();
export type Responsibility = z.infer<typeof ResponsibilitySchema>;

import { z } from "zod";
import { IdSchema, TimestampsSchema } from "./common.js";

/**
 * PC-18 — Minimum Viable Exploration. Before this milestone, an
 * uncommitted idea ("I'm thinking about starting a business") had
 * nowhere real to live: `signal-resolution`'s own `SignalCategory`
 * already names `EXPLORATION` as a real classification, but
 * `state-reconciliation`'s `CATEGORY_TO_ENTITY_KIND` map only knows
 * `NEED`/`GOAL`/`PROJECT` — an Exploration-classified Signal has
 * always honestly fallen through to `DEFERRED` ("no real
 * reconciliation rule exists yet"), never fabricated into a Need.
 *
 * This is a deliberately minimal, standalone leaf entity — never
 * wired into `state-reconciliation`/`signal-resolution` (that would
 * mean adding `EXPLORATION` to `ScopeKind`, a real, separate,
 * larger ripple this milestone does not make). An Exploration is
 * created directly, the same "quick capture" precedent `POST /signals`
 * already established for a Need — never routed through the Signal
 * resolution pipeline. "Exploration is not yet a Need" holds
 * structurally: nothing here can become a Need except through an
 * explicit, real, separate promotion action a person takes
 * (`promotedToGoalRef`/`promotedToNeedRef`), never automatically.
 *
 * `questions` is a plain array of real, open questions the person is
 * turning over — never a fabricated analysis, just what they
 * genuinely wrote down. No premature Task/Work generation is
 * representable here at all — there is no field for it.
 */
export const ExplorationStatusSchema = z.enum(["OPEN", "ARCHIVED"]);
export type ExplorationStatus = z.infer<typeof ExplorationStatusSchema>;

export const ExplorationSchema = z
  .object({
    id: IdSchema,
    workspaceId: IdSchema,
    topic: z.string().min(1),
    questions: z.array(z.string()).default([]),
    status: ExplorationStatusSchema,
    /** Set only once a real, explicit "Turn into Goal" action creates a real Goal from this Exploration — never inferred. */
    promotedToGoalRef: IdSchema.optional(),
    /** Set only once a real, explicit "Create Need" action creates a real Need from this Exploration — never inferred. */
    promotedToNeedRef: IdSchema.optional(),
    ...TimestampsSchema.shape,
  })
  .strict();
export type Exploration = z.infer<typeof ExplorationSchema>;

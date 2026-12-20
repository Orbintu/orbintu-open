import { z } from "zod";
import { IsoDateTimeSchema } from "./common.js";

/** Maps 1:1 onto `@orbintu/runtime`'s real `ActivityEntry` — `kind` is a real, closed event-class vocabulary, never free text a model could shape. */
export const ActivityItemSchema = z
  .object({
    at: IsoDateTimeSchema,
    ago: z.string(),
    kind: z.enum(["YOU_ASKED", "ORBI_UNDERSTOOD", "EVIDENCE_CHANGED", "ORBINTU_WORKED", "VERIFICATION", "WAITING", "NEEDS_YOU", "YOU_DECIDED", "CONTROL", "CORRECTION"]),
    heading: z.string(),
    text: z.string(),
    needId: z.string().nullable(),
  })
  .strict();
export type ActivityItem = z.infer<typeof ActivityItemSchema>;

export const ActivityProjectionSchema = z
  .object({
    items: z.array(ActivityItemSchema),
  })
  .strict();
export type ActivityProjection = z.infer<typeof ActivityProjectionSchema>;

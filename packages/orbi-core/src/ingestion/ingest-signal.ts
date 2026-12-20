import { ProvenanceSchema } from "@orbintu/domain";
import type { EventRepository } from "@orbintu/db";
import { eventLogReducer } from "../reducers/index.js";
import type { SharedState } from "../shared-state.js";
import type { IngestSignalOptions, IngestSignalResult, Signal } from "./types.js";

/**
 * The single front door from raw external signals into ORBI: persists the
 * signal as a canonical Event (idempotently — a replayed signal with the
 * same idempotencyKey is a no-op, not a duplicate), then folds it into
 * SharedState.
 *
 * Idempotency is end-to-end, not just at the database: a duplicate signal
 * must not double-apply to SharedState either, or "idempotent ingestion"
 * would be a lie one layer up.
 */
export async function ingestSignal(
  events: Pick<EventRepository, "createIdempotent">,
  state: SharedState,
  signal: Signal,
  options: IngestSignalOptions = {},
): Promise<IngestSignalResult> {
  ProvenanceSchema.parse(signal.provenance);

  const { event, created } = await events.createIdempotent(signal);
  const reducer = options.reducer ?? eventLogReducer;
  const nextState = created ? reducer(state, event) : state;

  return { event, created, state: nextState };
}

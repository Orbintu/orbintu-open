import type { EventRow } from "@orbintu/db";
import { applyEvent, type SharedState } from "../shared-state.js";
import type { Reducer } from "./types.js";

export type { Reducer } from "./types.js";

/** The always-applied bookkeeping reducer: version, lastEventId, per-type tallies. */
export const eventLogReducer: Reducer<SharedState> = applyEvent;

/**
 * Combines the bookkeeping reducer with any number of additional
 * domain-specific reducers (Need Runtime, O/R/B/I, ...), applying all of
 * them to each event in the order given. Each extra reducer only ever
 * sees the same event; none of them can hide state from the others,
 * matching "R/B/I ... do not maintain hidden canonical state."
 */
export function combineReducers(...extra: Reducer<SharedState>[]): Reducer<SharedState> {
  return (state, event) => extra.reduce((next, reducer) => reducer(next, event), eventLogReducer(state, event));
}

export function applyEventWithReducer(
  reducer: Reducer<SharedState>,
  state: SharedState,
  event: EventRow,
): SharedState {
  return reducer(state, event);
}

import type { ProjectOperatingModelRow } from "@orbintu/db";
import type { ContextCandidate } from "../context/index.js";

export interface ProjectContextOptions {
  /** Ids of facts/conventions/open loops the caller already knows are directly relevant right now (e.g. named in the current Requirement) — scored via `isExplicitReference`, never guessed at here. */
  explicitRefIds?: readonly string[];
}

type ProjectContextModel = Pick<ProjectOperatingModelRow, "workspaceId" | "currentState" | "conventions" | "openLoops">;

/**
 * Turns one real, persisted `ProjectOperatingModel` into individually
 * scoreable `ContextCandidate`s (`@orbintu/orbi-core`'s `context/`,
 * PR21) — never one giant blob candidate for "the Project." Each world
 * fact (`currentState`), convention, and unresolved open loop becomes its
 * own candidate; a caller feeds these into `activateContext` alongside
 * every other candidate type, so a request activates only the handful of
 * facts actually relevant to it (via real relevance scoring/scope
 * widening) instead of the caller dumping the entire Project into
 * whatever consumes the activated set next. This is the concrete
 * mechanism behind "Context Activator can obtain useful Project context
 * without dumping the entire Project into model context" — `activateContext`
 * itself is unchanged; this function only assembles its real input.
 *
 * A resolved open loop is excluded — it is no longer live context, same
 * "don't activate what's no longer relevant" discipline `context/`
 * already applies via staleness.
 */
export function toProjectContextCandidates(model: ProjectContextModel, options: ProjectContextOptions = {}): ContextCandidate[] {
  const explicit = new Set(options.explicitRefIds ?? []);
  const candidates: ContextCandidate[] = [];

  for (const fact of model.currentState) {
    candidates.push({
      type: "PROJECT",
      refId: fact.id,
      workspaceId: model.workspaceId,
      title: fact.statement,
      updatedAt: fact.observedAt,
      relations: { sameProject: true, isExplicitReference: explicit.has(fact.id) },
    });
  }

  for (const convention of model.conventions) {
    candidates.push({
      type: "PROJECT",
      refId: convention.id,
      workspaceId: model.workspaceId,
      title: convention.statement,
      description: convention.rationale,
      updatedAt: convention.createdAt,
      relations: { sameProject: true, isExplicitReference: explicit.has(convention.id) },
    });
  }

  for (const openLoop of model.openLoops) {
    if (openLoop.resolvedAt) continue;
    candidates.push({
      type: "PROJECT",
      refId: openLoop.id,
      workspaceId: model.workspaceId,
      title: openLoop.description,
      updatedAt: openLoop.openedAt,
      relations: { sameProject: true, isExplicitReference: explicit.has(openLoop.id) },
    });
  }

  return candidates;
}

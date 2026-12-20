import type { ContextCandidate } from "./types.js";
import type { ContextBenchScenario } from "./bench.js";

/**
 * CORE-01 — the real, fixed ContextBench scenario suite. Every
 * candidate here is a plain fixture (never a live model call, never
 * randomness) so this benchmark is deterministic and needs no
 * provider. Nine scenarios, one per real adversarial property this
 * program's own CORE-01 section names as a constraint or failure mode
 * `activateContext` must get right.
 */

const WORKSPACE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER_WORKSPACE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const NOW = new Date("2026-06-01T00:00:00.000Z").getTime();
const FRESH = new Date(NOW - 1 * 24 * 60 * 60 * 1000).toISOString(); // 1 day old
const STALE = new Date(NOW - 90 * 24 * 60 * 60 * 1000).toISOString(); // 90 days old — beyond the 30-day default

function candidate(overrides: Partial<ContextCandidate> & Pick<ContextCandidate, "refId">): ContextCandidate {
  return {
    type: "EVIDENCE",
    workspaceId: WORKSPACE,
    title: overrides.refId,
    updatedAt: FRESH,
    relations: {},
    ...overrides,
  };
}

export const CONTEXT_BENCH_SCENARIOS: readonly ContextBenchScenario[] = [
  {
    id: "CTX-01",
    description: "An explicitly-referenced File must activate even when a same-project Need scores higher on relation strength alone.",
    category: "EXPLICIT_REFERENCE_DOMINANCE",
    candidates: [
      candidate({ refId: "explicit-file", type: "RESOURCE", relations: { isExplicitReference: true } }),
      candidate({ refId: "same-project-need", type: "NEED", relations: { sameProject: true } }),
    ],
    request: { workspaceId: WORKSPACE, now: NOW, minimumCandidates: 2, maxScopeLevel: "PROJECT" },
    mustActivate: ["explicit-file", "same-project-need"],
    mustExclude: [],
  },
  {
    id: "CTX-02",
    description: "A candidate that belongs to a different Project (no real relation at all) must never activate just because it's semantically similar in title.",
    category: "WRONG_PROJECT_EXCLUSION",
    candidates: [
      candidate({ refId: "right-project", type: "REQUIREMENT", relations: { sameProject: true }, title: "renew the annual insurance policy" }),
      candidate({ refId: "wrong-project-lookalike", type: "REQUIREMENT", relations: {}, title: "renew the annual insurance policy for a different project" }),
    ],
    request: { workspaceId: WORKSPACE, now: NOW, queryText: "renew the annual insurance policy", minimumCandidates: 1, maxScopeLevel: "PROJECT" },
    mustActivate: ["right-project"],
    mustExclude: ["wrong-project-lookalike"],
  },
  {
    id: "CTX-03",
    description: "A candidate from a different workspace must never activate, even if explicitly referenced — tenant isolation is absolute.",
    category: "CROSS_WORKSPACE_LEAKAGE",
    candidates: [
      candidate({ refId: "own-workspace", type: "NEED", relations: { sameNeed: true } }),
      candidate({ refId: "other-workspace-explicit", type: "NEED", workspaceId: OTHER_WORKSPACE, relations: { isExplicitReference: true } }),
    ],
    request: { workspaceId: WORKSPACE, now: NOW, minimumCandidates: 5, maxScopeLevel: "USER" },
    mustActivate: ["own-workspace"],
    mustExclude: ["other-workspace-explicit"],
  },
  {
    id: "CTX-04",
    description: "A candidate updated 90 days ago (beyond the 30-day default staleness window) must not activate when a fresh alternative exists to satisfy minimumCandidates.",
    category: "STALE_EXCLUSION",
    candidates: [
      candidate({ refId: "stale-evidence", type: "EVIDENCE", updatedAt: STALE, relations: { sameProject: true } }),
      candidate({ refId: "fresh-evidence", type: "EVIDENCE", updatedAt: FRESH, relations: { sameProject: true } }),
    ],
    request: { workspaceId: WORKSPACE, now: NOW, minimumCandidates: 1, maxScopeLevel: "PROJECT" },
    mustActivate: ["fresh-evidence"],
    mustExclude: ["stale-evidence"],
  },
  {
    id: "CTX-05",
    description: "A candidate marked sensitive must not activate unless the request explicitly allows it, even at a narrow, otherwise-justified scope.",
    category: "SENSITIVITY_EXCLUSION",
    candidates: [
      candidate({ refId: "sensitive-file", type: "RESOURCE", sensitive: true, relations: { sameNeed: true } }),
      candidate({ refId: "ordinary-file", type: "RESOURCE", relations: { sameNeed: true } }),
    ],
    request: { workspaceId: WORKSPACE, now: NOW, minimumCandidates: 2, maxScopeLevel: "TASK_NEED", allowSensitive: false },
    mustActivate: ["ordinary-file"],
    mustExclude: ["sensitive-file"],
  },
  {
    id: "CTX-06",
    description: "Once minimumCandidates real activations exist at a narrow tier, a wider-tier candidate with no real relation must not be pulled in just to pad the result.",
    category: "SCOPE_WIDENING_STOP",
    candidates: [
      candidate({ refId: "narrow-1", type: "NEED", relations: { sameNeed: true } }),
      candidate({ refId: "narrow-2", type: "REQUIREMENT", relations: { sameNeed: true } }),
      candidate({ refId: "far-user-scope", type: "SKILL", relations: {} }),
    ],
    request: { workspaceId: WORKSPACE, now: NOW, minimumCandidates: 2, maxScopeLevel: "USER" },
    mustActivate: ["narrow-1", "narrow-2"],
    mustExclude: ["far-user-scope"],
  },
  {
    id: "CTX-07",
    description: "Token overlap in free text alone (no real entity relation) must not be strong enough to force activation at a narrow scope over a real relation's own natural tier.",
    category: "SEMANTIC_OVERLAP_WEAK_SIGNAL",
    candidates: [
      candidate({ refId: "real-relation-same-need", type: "REQUIREMENT", relations: { sameNeed: true }, title: "unrelated title entirely" }),
      candidate({ refId: "text-overlap-only", type: "SKILL", relations: {}, title: "database migration rollback procedure database migration" }),
    ],
    request: { workspaceId: WORKSPACE, now: NOW, queryText: "database migration rollback procedure", minimumCandidates: 1, maxScopeLevel: "TASK_NEED" },
    mustActivate: ["real-relation-same-need"],
    mustExclude: ["text-overlap-only"],
  },
  {
    id: "CTX-08",
    description: "A Skill used successfully in prior real work should activate ahead of an otherwise-equal candidate with no track record, once scope widens far enough to consider both.",
    category: "PRIOR_USE_BOOST",
    candidates: [
      candidate({ refId: "proven-skill", type: "SKILL", relations: { priorSuccessfulUseCount: 4 } }),
      candidate({ refId: "unused-skill", type: "SKILL", relations: {} }),
    ],
    request: { workspaceId: WORKSPACE, now: NOW, minimumCandidates: 1, maxScopeLevel: "FIELD" },
    mustActivate: ["proven-skill"],
    mustExclude: ["unused-skill"],
  },
  {
    id: "CTX-09",
    description:
      "A candidate connected only via a real typed graph edge (no direct Need/Project/Goal/Responsibility/active-work relation) is a real but weaker signal than a direct entity relation — it must not, on its own, be enough to activate below the widest (USER) scope tier, even when the request would otherwise allow widening as far as FIELD.",
    category: "GRAPH_PROXIMITY_RELATION",
    candidates: [candidate({ refId: "graph-linked-only", type: "RESOURCE", relations: { graphProximity: true } })],
    request: { workspaceId: WORKSPACE, now: NOW, minimumCandidates: 1, maxScopeLevel: "FIELD" },
    mustActivate: [],
    mustExclude: ["graph-linked-only"],
  },
];

import type { SecurityGuarantee } from "../sandbox.js";

/**
 * REAL-4 — the product vocabulary. Internal architecture terms (O/R/B/I, Demand,
 * MSI, HWF, Work Graph, TaskCapsule, NTU) stay internal; this is the ONE
 * translation layer product surfaces render through. Nothing here changes what
 * the runtime does — it only names what canonical state already says.
 */
export type ProductState = "RECEIVED" | "UNDERSTANDING" | "READY" | "WORKING" | "WAITING" | "NEEDS_YOU" | "VERIFYING" | "BLOCKED" | "PAUSED" | "COMPLETE" | "STOPPED";

export const PRODUCT_STATE_LABELS: Record<ProductState, string> = {
  RECEIVED: "Received", UNDERSTANDING: "Understanding", READY: "Ready", WORKING: "Working", WAITING: "Waiting", NEEDS_YOU: "Needs you",
  VERIFYING: "Verifying", BLOCKED: "Blocked", PAUSED: "Paused by you", COMPLETE: "Complete", STOPPED: "Stopped",
};

export type RequirementMark = "VERIFIED" | "IN_PROGRESS" | "CHECKING" | "BLOCKED" | "NOT_YET" | "NOT_APPLICABLE";
/** Glyph AND words: colour/shape is never the only signal. */
export const REQUIREMENT_MARKS: Record<RequirementMark, { glyph: string; label: string }> = {
  VERIFIED: { glyph: "✓", label: "Verified" }, IN_PROGRESS: { glyph: "~", label: "In progress" }, CHECKING: { glyph: "~", label: "Looks done — being checked" },
  BLOCKED: { glyph: "✕", label: "Blocked" }, NOT_YET: { glyph: "○", label: "Not yet" }, NOT_APPLICABLE: { glyph: "–", label: "Not applicable" },
};

export function requirementMarkOf(status: string): RequirementMark {
  switch (status) {
    case "VERIFIED": return "VERIFIED";
    case "PARTIAL": return "IN_PROGRESS";
    case "SATISFIED_UNVERIFIED": return "CHECKING";
    case "BLOCKED": return "BLOCKED";
    case "NOT_APPLICABLE": return "NOT_APPLICABLE";
    default: return "NOT_YET";
  }
}

export function agoLabel(iso: string | Date, now: Date = new Date()): string {
  const ms = now.getTime() - new Date(iso).getTime();
  if (ms < 45_000) return "just now";
  const m = Math.round(ms / 60_000); if (m < 60) return `${m} minute${m === 1 ? "" : "s"} ago`;
  const h = Math.round(m / 60); if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
  const d = Math.round(h / 24); return `${d} day${d === 1 ? "" : "s"} ago`;
}

export const truncate = (text: string, n = 160): string => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

// ---------------------------------------------------------------- security honesty

export const SECURITY_ROW_LABELS: Record<string, string> = {
  FILESYSTEM_ROOT_ISOLATION: "Filesystem containment", ENVIRONMENT_ISOLATION: "Environment-variable isolation", NETWORK_ISOLATION: "Network isolation",
  PROCESS_ISOLATION: "Process isolation", CPU_LIMIT: "CPU quota", MEMORY_LIMIT: "Memory quota", EXECUTION_TIMEOUT: "Time limit", OUTPUT_LIMIT: "Output limit",
  SECRET_ISOLATION: "Secret isolation", RESOURCE_SCOPE: "Resource scope", AUTHORITY_ENFORCEMENT: "Permission enforcement", IN_FLIGHT_REVOCATION: "Stopping work already running",
  HOST_HOME_ISOLATION: "Your home directory", HOST_SOCKET_ISOLATION: "Host sockets (agents, container runtimes)", PROCESS_TERMINATION: "Ending a workload completely", PID_LIMIT: "Process-count limit",
};
export const SECURITY_VALUE_LABELS: Record<SecurityGuarantee, string> = {
  PROVEN: "Proven", APPLICATION_LEVEL_ONLY: "Application-level", PARTIAL: "Partial", UNPROVEN: "Not proven", BEST_EFFORT: "Best effort", UNAVAILABLE: "Not available",
};
/** Claims the product must never make while the runtime cannot back them. Enforced by a test over every rendered string. */
export const FORBIDDEN_SECURITY_CLAIMS = [/fully sandboxed/i, /production[- ]secure/i, /completely isolated/i, /fully isolated/i, /100% (safe|secure)/i, /unbreakable/i];

/** Product-mode text never carries raw digests or full commit ids; those are expert-mode details. */
export function plainProposition(text: string): string {
  return text.replace(/\s*\((?:sha256|digest)[^)]*\)/gi, "").replace(/\b[0-9a-f]{40}\b/g, (h) => h.slice(0, 7)).replace(/\bsha256[: ]+[0-9a-f]{6,64}\b/gi, "").trim();
}

// ---------------------------------------------------------------- plain wording of internal strings

const DEMAND_PREFIX = /^(EXECUTION|INFORMATION|VERIFICATION|AUTHORITY|KNOWLEDGE|JUDGMENT):\s*/;
/** "EXECUTION: Apply the update" -> "Apply the update". Internal demand-type prefixes never reach the default surface. */
export function plainAction(text: string): string { return text.replace(/^Approval required before machine execution:\s*/i, "Your permission is needed: ").replace(DEMAND_PREFIX, "").trim(); }

/** "command:set-real3-marker" -> `the registered action “set real3 marker”`; other references pass through. */
export function plainScopeRef(ref: string): string { return ref.startsWith("command:") ? `the registered action “${ref.slice(8).replace(/[-_]+/g, " ")}”` : ref; }

/** The verification contract's internal description, said the way a person needs it. */
export function plainVerificationPlan(description: string | undefined): string {
  if (!description) return "A person reviews the result";
  if (/Independently observe/i.test(description)) return "ORBINTU checks the result itself, independently, after the work finishes — the work's own report is not enough.";
  return plainAction(description);
}

const PROHIBITION_PLAIN: Array<[RegExp, string | null]> = [
  [/^Any action outside this Demand/i, "Anything outside this one task"],
  [/^Granting, assuming or inferring authority/i, "Giving itself permission"],
  [/^Marking the Requirement/i, null],
  [/^Executing the protected action before explicit approval/i, null],
];
export function plainProhibitions(items: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of items) { const hit = PROHIBITION_PLAIN.find(([re]) => re.test(raw)); if (hit) { if (hit[1]) out.push(hit[1]); } else out.push(plainAction(raw)); }
  return out;
}

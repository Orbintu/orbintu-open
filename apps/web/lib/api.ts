import type {
  AuthorityScope,
  ConnectorConnection,
  Decision,
  DecisionQueueEntry,
  Exploration,
  FileResource,
  Goal,
  GoalDetail,
  LearningCandidate,
  Need,
  NeedDetail,
  NeedStatusView,
  OpenLoop,
  Portfolio,
  Project,
  ProjectDetail,
  Responsibility,
  ResponsibilityDetail,
  Telemetry,
  Workspace,
} from "./types.js";

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

export class UnauthenticatedError extends Error {
  constructor() {
    super("Not authenticated");
    this.name = "UnauthenticatedError";
  }
}

/**
 * PR55: real session cookies travel cross-origin between apps/web and
 * apps/api, so every request needs `credentials: "include"` — without
 * it the browser never sends or accepts the httpOnly session cookie.
 * Every mutating request additionally needs the real CSRF token
 * `apps/api`'s `GET /auth/csrf-token` issues; fetched lazily and cached
 * in memory for the life of the page, matching the same real token/
 * cookie pair every other real client of this API must present.
 */
let cachedCsrfToken: string | null = null;

async function fetchCsrfToken(): Promise<string> {
  const response = await fetch(`${API_BASE_URL}/auth/csrf-token`, { credentials: "include", cache: "no-store" });
  const { csrfToken } = (await response.json()) as { csrfToken: string };
  cachedCsrfToken = csrfToken;
  return csrfToken;
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const method = init?.method ?? "GET";
  const headers: Record<string, string> = { "Content-Type": "application/json", ...(init?.headers as Record<string, string> | undefined) };

  if (method !== "GET" && method !== "HEAD") {
    headers["x-csrf-token"] = cachedCsrfToken ?? (await fetchCsrfToken());
  }

  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    method,
    headers,
    credentials: "include",
    cache: "no-store",
  });

  if (response.status === 401) throw new UnauthenticatedError();
  if (!response.ok) {
    throw new Error(`${method} ${path} failed: ${response.status}`);
  }
  return response.json() as Promise<T>;
}

export interface CurrentUser {
  userId: string;
  workspaceId: string;
  email: string;
}

export async function getCurrentUser(): Promise<CurrentUser> {
  return apiFetch<CurrentUser>("/auth/me");
}

export async function register(email: string, password: string): Promise<{ userId: string; workspaceId: string }> {
  await fetchCsrfToken();
  return apiFetch("/auth/register", { method: "POST", body: JSON.stringify({ email, password }) });
}

export async function login(email: string, password: string): Promise<{ userId: string }> {
  await fetchCsrfToken();
  return apiFetch("/auth/login", { method: "POST", body: JSON.stringify({ email, password }) });
}

export async function logout(): Promise<void> {
  await apiFetch("/auth/logout", { method: "POST", body: "{}" });
  cachedCsrfToken = null;
}

export function getWorkspace() {
  return apiFetch<{ workspace: Workspace }>("/workspace");
}

export function getProjects() {
  return apiFetch<{ projects: Project[] }>("/projects");
}

export function getProjectDetail(id: string) {
  return apiFetch<ProjectDetail>(`/projects/${id}`);
}

/** PC-06 — Progressive Onboarding: the real place a Project actually gets created. */
export function createProject(title: string, goalId?: string) {
  return apiFetch<{ project: Project }>("/projects", { method: "POST", body: JSON.stringify({ title, goalId }) });
}

export function getGoals() {
  return apiFetch<{ goals: Goal[] }>("/goals");
}

/** PC-06 — Progressive Onboarding: the real place a Goal actually gets created. */
export function createGoal(title: string) {
  return apiFetch<{ goal: Goal }>("/goals", { method: "POST", body: JSON.stringify({ title }) });
}

export function getGoalDetail(id: string) {
  return apiFetch<GoalDetail>(`/goals/${id}`);
}

export function getResponsibilities() {
  return apiFetch<{ responsibilities: Responsibility[] }>("/responsibilities");
}

/** LPR-01 — the real place a Responsibility actually gets created; previously no route existed at all. */
export function createResponsibility(title: string) {
  return apiFetch<{ responsibility: Responsibility }>("/responsibilities", { method: "POST", body: JSON.stringify({ title }) });
}

export function getResponsibilityDetail(id: string) {
  return apiFetch<ResponsibilityDetail>(`/responsibilities/${id}`);
}

export function getFiles() {
  return apiFetch<{ files: FileResource[] }>("/files");
}

/** LPR-01 — a real reference to a file that already exists on the person's own disk; never an upload. Previously no route existed at all. */
export function createFile(name: string, location: string) {
  return apiFetch<{ file: FileResource }>("/files", { method: "POST", body: JSON.stringify({ name, location }) });
}

export function getNeeds(bucket?: "needs-you" | "working" | "waiting") {
  const query = bucket ? `?bucket=${bucket}` : "";
  return apiFetch<{ needs: Need[] }>(`/needs${query}`);
}

export function getNeedDetail(id: string) {
  return apiFetch<NeedDetail>(`/needs/${id}`);
}

export function createSignal(text: string) {
  return apiFetch<{ need: Need }>("/signals", {
    method: "POST",
    body: JSON.stringify({ text }),
  });
}

export function getNeedStatus(id: string) {
  return apiFetch<{ status: NeedStatusView }>(`/needs/${id}/status`);
}

export function stopNeed(id: string, expectedVersion: number) {
  return apiFetch<{ need: Need }>(`/needs/${id}/stop`, {
    method: "POST",
    body: JSON.stringify({ expectedVersion }),
  });
}

/** PC-11 — real, already-legal Need FSM transition to BLOCKED; no new NeedStatus value. */
export function pauseNeed(id: string, expectedVersion: number) {
  return apiFetch<{ need: Need }>(`/needs/${id}/pause`, {
    method: "POST",
    body: JSON.stringify({ expectedVersion }),
  });
}

/** PC-11 — resumes a real, BLOCKED Need to a real, legal active status (never CANCELLED — that stays Stop's own job). */
export function resumeNeed(id: string, expectedVersion: number, to: string) {
  return apiFetch<{ need: Need }>(`/needs/${id}/resume`, {
    method: "POST",
    body: JSON.stringify({ expectedVersion, to }),
  });
}

/**
 * RR/PC-05 — the real correction system (`applyCorrection`,
 * `packages/runtime`) reached from a real product route
 * (`POST /corrections`, `apps/api/src/routes/corrections.ts`) for the
 * first time. Only the one kind this app's UI currently offers a
 * control for — correcting a Requirement's own description — has a
 * dedicated client function; `POST /corrections` itself accepts every
 * real `CorrectionRequest` kind, so more UI controls can call the same
 * endpoint with a different `kind` without any new backend work.
 */
export function correctRequirementDescription(requirementId: string, description: string) {
  return apiFetch<{ outcome: unknown }>("/corrections", {
    method: "POST",
    body: JSON.stringify({ kind: "CORRECT_REQUIREMENT_DESCRIPTION", requirementId, description }),
  });
}

export function getPortfolio() {
  return apiFetch<{ portfolio: Portfolio }>("/portfolio");
}

/** LPR-05 — the real place a deadline (a TIME WaitCondition) actually gets created for a Need; previously no route existed at all. */
export function createDeadline(needId: string, description: string, wakeAt: string) {
  return apiFetch<{ waitCondition: unknown }>("/wait-conditions", {
    method: "POST",
    body: JSON.stringify({ needId, description, wakeAt }),
  });
}

/** PC-08/PC-19 — resolves a real WaitCondition (`WaitConditionRepository.resolve`, RR/PC gap closed). */
export function resolveWaitCondition(id: string, expectedVersion: number) {
  return apiFetch<{ waitCondition: unknown }>(`/wait-conditions/${id}/resolve`, {
    method: "POST",
    body: JSON.stringify({ expectedVersion }),
  });
}

export function getOpenLoops() {
  return apiFetch<{ openLoops: OpenLoop[] }>("/open-loops");
}

/** LPR-05 — the real place an Open Loop actually gets created; previously no route existed at all. */
export function createOpenLoop(what: string, waitingOn: string) {
  return apiFetch<{ openLoop: OpenLoop }>("/open-loops", { method: "POST", body: JSON.stringify({ what, waitingOn }) });
}

export function resolveOpenLoop(id: string) {
  return apiFetch<{ openLoop: OpenLoop }>(`/open-loops/${id}/resolve`, { method: "POST", body: "{}" });
}

export function reopenOpenLoop(id: string) {
  return apiFetch<{ openLoop: OpenLoop }>(`/open-loops/${id}/reopen`, { method: "POST", body: "{}" });
}

export function escalateOpenLoop(id: string) {
  return apiFetch<{ openLoop: OpenLoop }>(`/open-loops/${id}/escalate`, { method: "POST", body: "{}" });
}

/** PC-14 — the real "Retry" action: re-dispatches a real, already-attempted TaskCapsule via the exact same mechanism the backend already uses. */
export function retryTaskCapsule(id: string) {
  return apiFetch<{ outcome: { kind: string } }>(`/task-capsules/${id}/retry`, { method: "POST", body: "{}" });
}

export function getExplorations() {
  return apiFetch<{ explorations: Exploration[] }>("/explorations");
}

export function createExploration(topic: string) {
  return apiFetch<{ exploration: Exploration }>("/explorations", { method: "POST", body: JSON.stringify({ topic }) });
}

/** PC-18 — "Turn into Goal": a real, explicit promotion. Never automatic. */
export function promoteExplorationToGoal(id: string) {
  return apiFetch<{ exploration: Exploration; goal: Goal }>(`/explorations/${id}/promote-to-goal`, { method: "POST", body: "{}" });
}

/** PC-18 — "Create Need": a real, explicit promotion. Never automatic. */
export function createNeedFromExploration(id: string) {
  return apiFetch<{ exploration: Exploration; need: Need }>(`/explorations/${id}/create-need`, { method: "POST", body: "{}" });
}

export function archiveExploration(id: string) {
  return apiFetch<{ exploration: Exploration }>(`/explorations/${id}/archive`, { method: "POST", body: "{}" });
}

export function getDecisions() {
  return apiFetch<{ decisions: Decision[] }>("/decisions");
}

/** PC-09 — "Defer" reuses the real, existing BATCHED status; never a new enum. */
export function deferDecision(id: string, expectedVersion: number) {
  return apiFetch<{ entry: DecisionQueueEntry }>(`/decisions/${id}/defer`, {
    method: "POST",
    body: JSON.stringify({ expectedVersion }),
  });
}

/** PC-09 — the generic acknowledgment path for a real DecisionQueueEntry with no ApprovalRequest at all. */
export function resolveDecision(id: string, expectedVersion: number) {
  return apiFetch<{ entry: DecisionQueueEntry }>(`/decisions/${id}/resolve`, {
    method: "POST",
    body: JSON.stringify({ expectedVersion }),
  });
}

export function respondToDecision(input: {
  approvalRequestId: string;
  kind: "APPROVE" | "REJECT" | "MODIFY";
  narrowedScope?: AuthorityScope;
  rationale?: string;
}) {
  return apiFetch<{ result: { outcome: string } }>("/decisions/respond", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function getLearningCandidates() {
  return apiFetch<{ candidates: LearningCandidate[] }>("/learning");
}

export function rejectLearningCandidate(id: string, expectedVersion: number) {
  return apiFetch<{ candidate: LearningCandidate }>(`/learning/${id}/reject`, {
    method: "POST",
    body: JSON.stringify({ expectedVersion }),
  });
}

export function getConnectors() {
  return apiFetch<{ connections: ConnectorConnection[] }>("/connectors");
}

/** PC-24 — Core Product Telemetry: every field a real, live-computed count, never a fabricated metric. */
export function getTelemetry() {
  return apiFetch<{ telemetry: Telemetry }>("/telemetry");
}

export function disconnectConnector(id: string) {
  return apiFetch<{ connection: ConnectorConnection }>(`/connectors/${id}/disconnect`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

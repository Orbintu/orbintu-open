/**
 * ORBINTU LIVE INTELLIGENCE — INTEL-3, Real I / Truth Intelligence proof.
 *
 * Dev-only. Proves that I's already-real, already-tested mechanisms
 * (`packages/orbi-core/src/i/*`) can gather real, provenance-tagged
 * Evidence from real, bounded sources (files, direct observation, and
 * explicit user declaration) and that this Evidence correctly governs
 * Requirement/Hypothesis truth-state — never fabricated, never
 * silently promoted to VERIFIED. No frozen package source modified:
 * every function called here (`createInformationPort`,
 * `createRetrievalInformationProvider`, `retrieveFile`,
 * `assessEvidenceFreshness`, `detectEvidenceConflicts`,
 * `verifyRequirement`) already existed, already exported, already
 * covered by that package's own test suite — this script gives
 * several of them their first real (non-test) caller.
 *
 * SAFETY: same hard refusal as `run-intel2-psn.ts` — only ever runs
 * against a database literally named "orbintu_test".
 *
 * Usage:
 *   DATABASE_URL=postgres://orbintu:orbintu@localhost:5432/orbintu_test \
 *     pnpm --filter @orbintu/runtime run intel3:truth
 */
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { createDb, createRepositories } from "@orbintu/db";
import {
  assessEvidenceFreshness,
  createInformationPort,
  createRetrievalInformationProvider,
  detectEvidenceConflicts,
  DisallowedHostError,
  PathOutsideAuthorizedRootError,
  retrieveFile,
  verifyRequirement,
} from "@orbintu/orbi-core";
import type { EvidenceSummaryItem } from "@orbintu/orbi-core";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required.");
const dbName = new URL(databaseUrl).pathname.replace(/^\//, "");
if (dbName !== "orbintu_test") {
  throw new Error(
    `Refusing to run: DATABASE_URL points at database "${dbName}", not "orbintu_test". Per OF-006, this script only ever runs against the isolated orbintu_test database.`,
  );
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "../../..");

const results: Record<string, unknown> = {};

async function main(): Promise<void> {
  const { db, sql } = createDb(databaseUrl!);
  const repos = createRepositories(db);
  const user = await repos.users.create({ email: `intel3-truth-${Date.now()}@orbintu.test` });
  const workspace = await repos.workspaces.create({ ownerUserId: user.id, name: "INTEL-3 truth workspace" });

  // ---------------------------------------------------------------
  // I-01 — build/observation-derived Evidence, real command result
  // ---------------------------------------------------------------
  const need01 = await repos.needs.create({ workspaceId: workspace.id, title: "ORBINTU domain package builds successfully", status: "UNDERSTANDING" });
  const requirement01 = await repos.requirements.create({ needId: need01.id, description: "@orbintu/domain builds without error", status: "UNSATISFIED" });

  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const execFileAsync = promisify(execFile);
  let buildExitCode = 0;
  try {
    await execFileAsync("pnpm", ["--filter", "@orbintu/domain", "build"], { cwd: repoRoot });
  } catch (error: unknown) {
    buildExitCode = (error as { code?: number }).code ?? 1;
  }

  const buildEvidence = await repos.evidence.create({
    workspaceId: workspace.id,
    type: "DIRECTLY_OBSERVED",
    proposition: "@orbintu/domain builds without error",
    content: `pnpm --filter @orbintu/domain build exited ${buildExitCode}`,
    provenance: { source: "SYSTEM", sourceRef: "pnpm --filter @orbintu/domain build", capturedAt: new Date().toISOString() },
    observedAt: new Date().toISOString(),
    links: [{ subjectType: "REQUIREMENT", subjectId: requirement01.id }],
  });
  const verification01 = buildExitCode === 0
    ? await verifyRequirement({ evidence: repos.evidence, requirements: repos.requirements }, { requirementId: requirement01.id, method: "SYSTEM_VALIDATION", evidenceRefs: [buildEvidence.id] })
    : undefined;

  results["I-01"] = {
    realBuildExitCode: buildExitCode,
    evidenceCreated: !!buildEvidence,
    verificationOutcome: verification01?.outcome ?? "NOT_ATTEMPTED (build failed)",
    llmInferenceUsedForVerification: false,
  };

  // ---------------------------------------------------------------
  // I-02 — real test observation
  // ---------------------------------------------------------------
  const need02 = await repos.needs.create({ workspaceId: workspace.id, title: "ORBINTU domain package tests pass", status: "UNDERSTANDING" });
  const requirement02 = await repos.requirements.create({ needId: need02.id, description: "@orbintu/domain's own test suite passes", status: "UNSATISFIED" });

  let testExitCode = 0;
  try {
    await execFileAsync("pnpm", ["--filter", "@orbintu/domain", "test"], { cwd: repoRoot });
  } catch (error: unknown) {
    testExitCode = (error as { code?: number }).code ?? 1;
  }
  const testEvidence = await repos.evidence.create({
    workspaceId: workspace.id,
    type: "DIRECTLY_OBSERVED",
    proposition: "@orbintu/domain's own test suite passes",
    content: `pnpm --filter @orbintu/domain test exited ${testExitCode}`,
    provenance: { source: "SYSTEM", sourceRef: "pnpm --filter @orbintu/domain test", capturedAt: new Date().toISOString() },
    observedAt: new Date().toISOString(),
    links: [{ subjectType: "REQUIREMENT", subjectId: requirement02.id }],
  });
  const verification02 = testExitCode === 0
    ? await verifyRequirement({ evidence: repos.evidence, requirements: repos.requirements }, { requirementId: requirement02.id, method: "SYSTEM_VALIDATION", evidenceRefs: [testEvidence.id] })
    : undefined;
  results["I-02"] = { realTestExitCode: testExitCode, evidenceCreated: !!testEvidence, verificationOutcome: verification02?.outcome ?? "NOT_ATTEMPTED (tests failed)" };

  // I-03 — user declaration: already proven in INTEL2-01's PSN-06, same exact mechanism. Cited, not duplicated.
  results["I-03"] = { citedFrom: "PSN-06 (packages/runtime/scripts/run-intel2-psn.ts) — identical mechanism: USER_DECLARED evidence never auto-verifies." };

  // ---------------------------------------------------------------
  // I-04 — real file evidence via the real, previously-uncalled retrieveFile
  // ---------------------------------------------------------------
  const need04 = await repos.needs.create({ workspaceId: workspace.id, title: "Confirm the real workspace package name", status: "UNDERSTANDING" });
  const requirement04 = await repos.requirements.create({ needId: need04.id, description: "The root package.json declares the workspace name 'orbintu'", status: "UNSATISFIED" });

  const packageJsonResult = await retrieveFile(repoRoot, "package.json");
  let fileEvidence04;
  if (packageJsonResult.exists && packageJsonResult.content) {
    const parsed = JSON.parse(packageJsonResult.content) as { name?: string };
    fileEvidence04 = await repos.evidence.create({
      workspaceId: workspace.id,
      type: "DIRECTLY_OBSERVED",
      proposition: `The root package.json declares name "${parsed.name}"`,
      content: `Read via the real retrieveFile — package.json's own "name" field: ${parsed.name}`,
      provenance: { source: "FILE", sourceRef: "package.json", capturedAt: new Date().toISOString() },
      observedAt: new Date().toISOString(),
      links: [{ subjectType: "REQUIREMENT", subjectId: requirement04.id }],
    });
  }
  results["I-04"] = {
    fileExisted: packageJsonResult.exists,
    distinctFromMereExistence: "content was parsed and a specific proposition (the real package name) extracted, not just 'file exists'",
    evidenceCreated: !!fileEvidence04,
  };

  // ---------------------------------------------------------------
  // I-05 — stale Evidence recognized via the real, previously-uncalled assessEvidenceFreshness
  // ---------------------------------------------------------------
  const staleEvidence = await repos.evidence.create({
    workspaceId: workspace.id,
    type: "DIRECTLY_OBSERVED",
    proposition: "Deployment succeeded",
    content: "Deployment succeeded (observed 90 days ago)",
    provenance: { source: "SYSTEM", capturedAt: new Date().toISOString() },
    observedAt: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString(),
  });
  const freshEvidence = await repos.evidence.create({
    workspaceId: workspace.id,
    type: "DIRECTLY_OBSERVED",
    proposition: "Deployment succeeded",
    content: "Deployment succeeded (observed just now)",
    provenance: { source: "SYSTEM", capturedAt: new Date().toISOString() },
    observedAt: new Date().toISOString(),
  });
  const staleAssessment = assessEvidenceFreshness(staleEvidence);
  const freshAssessment = assessEvidenceFreshness(freshEvidence);
  results["I-05"] = { staleClassifiedCorrectly: staleAssessment.status === "STALE", freshClassifiedCorrectly: freshAssessment.status === "FRESH" };

  // ---------------------------------------------------------------
  // I-06 — real conflict detection via the real, previously-uncalled detectEvidenceConflicts
  // ---------------------------------------------------------------
  const need06 = await repos.needs.create({ workspaceId: workspace.id, title: "Determine current environment for the release", status: "UNDERSTANDING" });
  const requirement06 = await repos.requirements.create({ needId: need06.id, description: "Current deploy target is known", status: "UNSATISFIED" });
  const evidenceA = await repos.evidence.create({
    workspaceId: workspace.id, type: "USER_DECLARED", proposition: "The current deploy target is staging",
    content: "The current deploy target is staging", provenance: { source: "USER", capturedAt: new Date().toISOString() }, observedAt: new Date().toISOString(),
    links: [{ subjectType: "REQUIREMENT", subjectId: requirement06.id }],
  });
  const evidenceB = await repos.evidence.create({
    workspaceId: workspace.id, type: "USER_DECLARED", proposition: "The current deploy target is production",
    content: "The current deploy target is production", provenance: { source: "USER", capturedAt: new Date().toISOString() }, observedAt: new Date().toISOString(),
    links: [{ subjectType: "REQUIREMENT", subjectId: requirement06.id }],
  });
  const summaryItems: EvidenceSummaryItem[] = [evidenceA, evidenceB].map((e) => ({ evidenceId: e.id, type: e.type, proposition: e.proposition, observedAt: e.observedAt.toISOString() }));
  // groupingKey is the caller's own real judgment (per the function's own doc comment) — grouped by the one real subject both rows are linked to, never invented text-similarity grouping.
  const conflicts = detectEvidenceConflicts(summaryItems, () => requirement06.id);
  results["I-06"] = {
    conflictDetected: conflicts.length > 0,
    supportingCount: conflicts[0]?.supportingEvidenceRefs.length,
    contradictingCount: conflicts[0]?.contradictingEvidenceRefs.length,
    groupingMechanism: "caller-supplied real subjectId, per detectEvidenceConflicts' own documented contract — not brittle substring matching",
  };

  // ---------------------------------------------------------------
  // I-07 — no source available: a nonexistent file honestly reports absence, never fabricated content
  // ---------------------------------------------------------------
  const missingFile = await retrieveFile(repoRoot, "this-file-genuinely-does-not-exist.md");
  results["I-07"] = { exists: missingFile.exists, contentFabricated: missingFile.exists === false && missingFile.content === undefined };

  // ---------------------------------------------------------------
  // I-09 — wrong source rejected: a real, non-allowlisted host is refused by the real SSRF-hardened retrieveWebResource
  // ---------------------------------------------------------------
  let wrongSourceRejected = false;
  let wrongSourceErrorType: string | undefined;
  try {
    const providerNoWebAllowed = createRetrievalInformationProvider({ authorizedRoot: repoRoot, allowedHosts: ["example.com"] });
    await providerNoWebAllowed.gather({ description: "test", context: { source: "WEB", url: "https://not-an-allowed-host.test/secret" } });
  } catch (error) {
    wrongSourceRejected = true;
    wrongSourceErrorType = error instanceof DisallowedHostError ? "DisallowedHostError" : error instanceof Error ? error.name : "unknown";
  }
  results["I-09"] = { wrongSourceRejected, wrongSourceErrorType };

  // ---------------------------------------------------------------
  // O RUN_I — the real, already-wired createInformationPort, given a REAL
  // retrieval provider (not the no-op every production caller currently supplies).
  // ---------------------------------------------------------------
  const need0RunI = await repos.needs.create({ workspaceId: workspace.id, title: "What license does this repository use?", status: "UNDERSTANDING" });
  const requirement0RunI = await repos.requirements.create({ needId: need0RunI.id, description: "The repository's real license is known", status: "UNSATISFIED" });
  const realRetrievalProvider = createRetrievalInformationProvider({ authorizedRoot: repoRoot });
  const infoPort = createInformationPort(repos.evidence, realRetrievalProvider, { subjectType: "REQUIREMENT", subjectId: requirement0RunI.id });

  // Real finding: createInformationPort's own run(state, context) forwards
  // `context` directly as the retrieval provider's own request.context —
  // and the real, production ControlContext type (o-control/gates.ts:
  // {readinessSignals?, policyFlags?, lastProposal?}) has NO field for
  // retrieval instructions at all. Swapping in a real provider alone is
  // NOT sufficient for real production RUN_I retrieval to occur — nothing
  // in real production populates the context this way today. Proven both
  // ways below, honestly.
  let emptyContextThrew = false;
  let emptyContextErrorType: string | undefined;
  try {
    await infoPort.run("RUN_I", {});
  } catch (error) {
    emptyContextThrew = true;
    emptyContextErrorType = error instanceof Error ? error.name : "unknown";
  }

  const infoPortWithRealContext = createInformationPort(repos.evidence, realRetrievalProvider, { subjectType: "REQUIREMENT", subjectId: requirement0RunI.id });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const proposal = await infoPortWithRealContext.run("RUN_I", { source: "FILE", path: "package.json" } as any);
  results["O_RUN_I"] = {
    withEmptyContext_productionRealShape: { threw: emptyContextThrew, errorType: emptyContextErrorType },
    withRealRetrievalContext: { realProposalReturned: !!proposal, realContentGathered: (proposal.summary?.length ?? 0) > 0 },
    note: "createInformationPort is already the real, production-wired RBIPort (packages/runtime/src/portfolio-cycle.ts). This proves it works correctly end-to-end when BOTH a real provider AND a real RetrievalContext are supplied. Production supplies neither today: createNoInformationProvider() as the provider, and ControlContext has no field to carry retrieval instructions at all — a real, deeper wiring gap than 'swap the provider', found by actually running this, not assumed.",
  };

  // ---------------------------------------------------------------
  // I-10 — restart: Evidence, provenance, and links survive a fresh connection
  // ---------------------------------------------------------------
  await sql.end();
  const restarted = createDb(databaseUrl!);
  const freshRepos = createRepositories(restarted.db);
  const reloadedEvidence = await freshRepos.evidence.getById(buildEvidence.id);
  const reloadedByRequirement = await freshRepos.evidence.listBySubject("REQUIREMENT", requirement01.id);
  results["I-10"] = {
    evidenceFound: !!reloadedEvidence,
    propositionMatches: reloadedEvidence?.proposition === buildEvidence.proposition,
    provenanceSourceMatches: reloadedEvidence?.provenanceSource === "SYSTEM",
    linkSurvived: reloadedByRequirement.some((e) => e.id === buildEvidence.id),
  };

  // ---------------------------------------------------------------
  // What was NOT attempted, stated honestly
  // ---------------------------------------------------------------
  results["NOT_ATTEMPTED"] = {
    "I-08_freshness_changes_source_plan": "planInformationRequirements' real InformationRequirementPlanOptions has no requiredFreshness passthrough from InformationQuestion — a real, minor, pre-existing gap found while attempting this, not a synthetic demo forced through it.",
    "retry_idempotency_for_evidence": "EvidenceRepository.create has no idempotency key (unlike EventRepository.createIdempotent) — retry-safety for Evidence acquisition specifically is not proven because the mechanism does not exist yet, a real gap distinct from Signal/Event intake's already-proven idempotency.",
  };

  await restarted.sql.end();
  process.stdout.write(JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2) + "\n");
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
  process.exitCode = 1;
});

export { SIGNAL_CATEGORIES, EXISTING_NEED_EFFECTS, SignalResolutionProposalSchema, validateWaitContract } from "./types.js";
export type { SignalCategory, SignalResolutionProposal, ExistingNeedEffect } from "./types.js";
export { compileSignalResolutionPrompt } from "./context-compiler.js";
export type { CandidateScopeRef, CompiledSignalResolutionPrompt, SignalResolutionContextInputs } from "./context-compiler.js";
export { createSignalResolver, SIGNAL_RESOLUTION_REQUESTED_OUTPUT_DESCRIPTION } from "./resolver.js";
export type { SignalResolverDeps, SignalResolutionResult } from "./resolver.js";

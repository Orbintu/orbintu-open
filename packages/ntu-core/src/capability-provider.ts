import type { CapabilityAvailability, CapabilityKind, DeviceResource } from "@orbintu/domain";

/**
 * NTU EXECUTION CAPABILITY — the minimum runtime abstraction a future USER-OWNED capability (a model the user provides — hosted or local —, a terminal, browser,
 * filesystem, a code host, apps/services/devices — categories only, none integrated here) will implement. It is a VIEW, not a registry: canonical ownership stays
 * with the existing `DeviceResource` and `CapabilityRegistryEntry`; nothing here persists.
 *
 * Invariant: ORBI credential != NTU user credential. This interface carries NO secret value. An optional `secretRef` is a REFERENCE the authorized
 * runtime boundary resolves at call time with the user's own scoped credential store; ORBI's model supply (ModelGateway / credential pools / catalog)
 * is never a source for it and never receives it.
 */
export const NTU_LOCALITIES = ["LOCAL_DEVICE", "USER_CLOUD", "USER_API"] as const;
export type NTULocality = (typeof NTU_LOCALITIES)[number];

export interface NTUCapabilityProvider {
  readonly id: string;
  /** The shared, provider-neutral vocabulary (`CapabilityKind`). The same words as ORBI's coverage view, but a different plane, owner and credential. */
  readonly capabilityClasses: readonly CapabilityKind[];
  readonly locality: NTULocality;
  readonly availability: CapabilityAvailability;
  /** Plain-language description of what the user authorized. Never authority by itself — a real ExecutionGrant/PolicyRule/TaskCapsule permission remains the only authority. Empty = nothing declared (treat as none). */
  readonly permissions: string;
  /** A user-scoped secret REFERENCE (`env:NAME`, `keychain:NAME`, `vault:path`). Never a value. Resolved only at the authorized runtime boundary. */
  readonly secretRef?: string;
}

export interface NTUExecutionContext {
  readonly locality?: NTULocality;
}

const SECRET_REF_PATTERN = /^(env|keychain|vault):[A-Za-z0-9_][A-Za-z0-9_./-]{0,127}$/;
/** True only for a reference of the form `env:NAME` / `keychain:NAME` / `vault:path`. A pasted raw key does not match (and must never be echoed by a caller's error). */
export function isSecretReference(value: string): boolean {
  return SECRET_REF_PATTERN.test(value);
}

/** Reuse, not a new registry: a user's registered `DeviceResource` is an NTU capability provider on its own device. Carries no secret. */
export function ntuCapabilityProviderFromDeviceResource(resource: Pick<DeviceResource, "id" | "capabilities" | "availability" | "permissions">): NTUCapabilityProvider {
  return {
    id: resource.id,
    capabilityClasses: [...resource.capabilities],
    locality: "LOCAL_DEVICE",
    availability: resource.availability,
    permissions: resource.permissions ?? "",
  };
}

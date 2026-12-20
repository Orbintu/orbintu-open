import { and, eq } from "drizzle-orm";
import type { Db } from "../client.js";
import { externalIdentities, users, workspaces } from "../schema/index.js";
import type { ExternalIdentityRepository, ResolveExternalIdentityInput, ResolvedExternalIdentity } from "./types.js";

const UNIQUE_VIOLATION = "23505";

/**
 * drizzle-orm/postgres-js wraps the real `postgres` driver error under
 * `.cause` (a `DrizzleQueryError`, not the raw `PostgresError` itself) —
 * this unwraps up to one level so a real `23505` unique-violation is
 * still recognized regardless of which layer threw it.
 */
function constraintViolated(error: unknown): string | null {
  for (const candidate of [error, (error as { cause?: unknown } | null)?.cause]) {
    if (typeof candidate !== "object" || candidate === null) continue;
    if ((candidate as { code?: unknown }).code !== UNIQUE_VIOLATION) continue;
    const constraintName = (candidate as { constraint_name?: unknown }).constraint_name;
    return typeof constraintName === "string" ? constraintName : "";
  }
  return null;
}

/** Real, surfaced ambiguity — never a silent merge or a silent second account. See the "Do not use email alone as the permanent mapping key" invariant this repository's `resolveOrProvision` is built around. */
export class ExternalIdentityEmailConflictError extends Error {
  constructor(email: string) {
    super(`An account already exists for ${email} that is not linked to this external identity`);
    this.name = "ExternalIdentityEmailConflictError";
  }
}

export function createExternalIdentityRepository(db: Db): ExternalIdentityRepository {
  return {
    async findByProviderSubject(provider, providerSubject) {
      const rows = await db
        .select()
        .from(externalIdentities)
        .where(and(eq(externalIdentities.provider, provider), eq(externalIdentities.providerSubject, providerSubject)))
        .limit(1);
      return rows[0] ?? null;
    },

    async resolveOrProvision(input: ResolveExternalIdentityInput): Promise<ResolvedExternalIdentity> {
      const existing = await db
        .select()
        .from(externalIdentities)
        .where(and(eq(externalIdentities.provider, input.provider), eq(externalIdentities.providerSubject, input.providerSubject)))
        .limit(1);

      if (existing[0]) {
        return resolveExisting(db, existing[0].id, false);
      }

      try {
        return await db.transaction(async (tx) => {
          const [user] = await tx.insert(users).values({ email: input.email }).returning();
          const [workspace] = await tx.insert(workspaces).values({ ownerUserId: user!.id, name: "My Workspace" }).returning();
          const [identity] = await tx
            .insert(externalIdentities)
            .values({ provider: input.provider, providerSubject: input.providerSubject, orbiUserId: user!.id })
            .returning();
          return { user: user!, workspace: workspace!, identity: identity!, firstLogin: true };
        });
      } catch (error) {
        const constraint = constraintViolated(error);
        if (constraint === null) throw error;

        // A concurrent first-login for the same identity can trip EITHER unique
        // constraint depending on timing: `users` is inserted before
        // `external_identities` above, so a race between two requests for the
        // SAME (provider, providerSubject) is actually MORE likely to hit
        // `users_email_unique` than the identity table's own constraint — the
        // previous version of this code treated any `users_email_unique` hit as
        // an unconditional, genuine conflict, which misclassified exactly that
        // race. Check for the real race-winner identity FIRST, regardless of
        // which constraint name fired: if a real link for this exact
        // (provider, providerSubject) now exists, this was always the same
        // identity racing itself, not a genuine conflict — our transaction
        // rolled back in full (no orphaned User/Workspace survives), so resolve
        // to the winner's real link.
        const winner = await db
          .select()
          .from(externalIdentities)
          .where(and(eq(externalIdentities.provider, input.provider), eq(externalIdentities.providerSubject, input.providerSubject)))
          .limit(1);
        if (winner[0]) return resolveExisting(db, winner[0].id, false);

        // No matching identity resolved it — a real, different account already
        // owns this email, genuinely unlinked to this external identity.
        if (constraint === "users_email_unique") throw new ExternalIdentityEmailConflictError(input.email);
        throw error;
      }
    },
  };
}

async function resolveExisting(db: Db, identityId: string, firstLogin: boolean): Promise<ResolvedExternalIdentity> {
  const [identity] = await db
    .update(externalIdentities)
    .set({ lastAuthenticatedAt: new Date() })
    .where(eq(externalIdentities.id, identityId))
    .returning();
  if (!identity) throw new Error(`external_identities row ${identityId} disappeared between resolve and update`);

  const [user] = await db.select().from(users).where(eq(users.id, identity.orbiUserId)).limit(1);
  if (!user) throw new Error(`external identity ${identityId} links to nonexistent user ${identity.orbiUserId}`);

  const [workspace] = await db.select().from(workspaces).where(eq(workspaces.ownerUserId, user.id)).limit(1);
  if (!workspace) throw new Error(`user ${user.id} owns no Workspace — should never happen post-provisioning`);

  return { user, workspace, identity, firstLogin };
}

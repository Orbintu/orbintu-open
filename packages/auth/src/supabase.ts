import { createRemoteJWKSet, decodeProtectedHeader, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from "jose";

export class SupabaseTokenVerificationError extends Error {
  constructor(reason: string) {
    super(`Supabase access token verification failed: ${reason}`);
    this.name = "SupabaseTokenVerificationError";
  }
}

export interface VerifiedSupabaseIdentity {
  /** The Supabase Auth `sub` claim — that project's stable, unique identifier for this identity. Never a local User id. */
  supabaseUserId: string;
  /** Supabase's own `email` claim, present for every email/password or email-OTP identity. Undefined for identity methods that carry no email. */
  email?: string;
}

export interface SupabaseVerifierConfig {
  /** Legacy HS256 shared secret (Project Settings -> API -> JWT Secret). */
  jwtSecret?: string;
  /** Project URL (`https://<ref>.supabase.co`). Enables asymmetric verification against the project's JWKS and pins the token issuer to `<url>/auth/v1`. */
  supabaseUrl?: string;
  /** Key set used for asymmetric tokens instead of fetching `<url>/auth/v1/.well-known/jwks.json`. Tests inject a local set here. */
  jwks?: JWTVerifyGetKey;
}

const ASYMMETRIC_ALGORITHMS = ["ES256", "RS256"];
const remoteKeySets = new Map<string, JWTVerifyGetKey>();

function remoteKeySet(supabaseUrl: string): JWTVerifyGetKey {
  const url = `${supabaseUrl.replace(/\/+$/, "")}/auth/v1/.well-known/jwks.json`;
  let keySet = remoteKeySets.get(url);
  if (!keySet) {
    keySet = createRemoteJWKSet(new URL(url));
    remoteKeySets.set(url, keySet);
  }
  return keySet;
}

/**
 * PLATFORM-02 — real verification of a Supabase Auth access token.
 * This never trusts anything read out of the token before the
 * signature is checked — `jwtVerify` fails the whole call on a bad
 * signature, a wrong `aud`/`iss`, or an expired `exp`, before any
 * claim is returned to the caller. Model claim is not Evidence, and
 * neither is an unverified JWT claim.
 *
 * Two signing schemes, chosen by the token header's `alg`:
 * - HS256 — the legacy shared secret (`jwtSecret`).
 * - ES256/RS256 — the project's asymmetric signing keys, verified
 *   against its published JWKS (`supabaseUrl`). Projects created with
 *   the newer signing keys (e.g. `orbintu-prod`) issue these.
 * Each verifier accepts only its own algorithms, so the unverified
 * header can select a verifier but can never downgrade one. When
 * `supabaseUrl` is set, the issuer is pinned for both schemes.
 *
 * A plain string argument is the legacy HS256 secret.
 */
export async function verifySupabaseAccessToken(accessToken: string, config: string | SupabaseVerifierConfig): Promise<VerifiedSupabaseIdentity> {
  const { jwtSecret, supabaseUrl, jwks } = typeof config === "string" ? { jwtSecret: config } : config;
  const issuer = supabaseUrl ? `${supabaseUrl.replace(/\/+$/, "")}/auth/v1` : undefined;

  let payload: JWTPayload;
  try {
    const { alg } = decodeProtectedHeader(accessToken);
    if (alg === "HS256") {
      if (!jwtSecret) throw new Error("HS256 token but no JWT secret is configured");
      ({ payload } = await jwtVerify(accessToken, new TextEncoder().encode(jwtSecret), { algorithms: ["HS256"], issuer }));
    } else if (typeof alg === "string" && ASYMMETRIC_ALGORITHMS.includes(alg)) {
      const keySet = jwks ?? (supabaseUrl ? remoteKeySet(supabaseUrl) : undefined);
      if (!keySet) throw new Error(`${alg} token but no Supabase URL is configured to fetch signing keys from`);
      ({ payload } = await jwtVerify(accessToken, keySet, { algorithms: ASYMMETRIC_ALGORITHMS, issuer }));
    } else {
      throw new Error(`unsupported signing algorithm ${String(alg)}`);
    }
  } catch (error) {
    throw new SupabaseTokenVerificationError(error instanceof Error ? error.message : "unknown error");
  }

  if (typeof payload.sub !== "string" || payload.sub.length === 0) {
    throw new SupabaseTokenVerificationError("token has no subject claim");
  }
  if (payload.aud !== "authenticated") {
    throw new SupabaseTokenVerificationError("token audience is not 'authenticated'");
  }

  const email = typeof payload.email === "string" ? payload.email : undefined;
  return { supabaseUserId: payload.sub, email };
}

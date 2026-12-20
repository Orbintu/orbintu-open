import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { NTU_LOCALITIES, isSecretReference, ntuCapabilityProviderFromDeviceResource } from "../src/index.js";

/**
 * NTU is the user's execution runtime. ORBI's intelligence supply (ModelGateway, credential pools, the model catalog, the evaluation lifecycle, NVIDIA)
 * is a different plane with different credentials and must be unreachable from this package — structurally, not by convention.
 */
const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sources = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(path.join(dir, n)).isDirectory() ? sources(path.join(dir, n)) : n.endsWith(".ts") ? [path.join(dir, n)] : []));

describe("ntu-core has no dependency on ORBI's intelligence supply", () => {
  it("package.json does not depend on @orbintu/model-gateway", () => {
    const pkg = JSON.parse(readFileSync(path.join(PKG, "package.json"), "utf8")) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    expect({ ...pkg.dependencies, ...pkg.devDependencies }).not.toHaveProperty("@orbintu/model-gateway");
  });

  it("no source file CODE imports or references the gateway, a credential pool, the model catalog, a provider adapter, or a vendor (comments explaining the boundary are exempt)", () => {
    const code = (f: string) => readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
    const offenders = sources(path.join(PKG, "src")).filter((f) => /model-gateway|credential-?pool|ModelCatalog|createModelCatalogRouter|ReasoningProvider|NVIDIA|nvapi|MODEL_API_KEY|ORBINTU_NVIDIA/i.test(code(f)));
    expect(offenders.map((f) => path.relative(PKG, f))).toEqual([]);
  });
});

describe("NTUCapabilityProvider — a view over existing DeviceResource, carrying no secret", () => {
  it("is derived from a DeviceResource (reuse, no new registry) and never carries a credential", () => {
    const provider = ntuCapabilityProviderFromDeviceResource({ id: "dev-1", capabilities: ["CODING", "REPOSITORY_READ"], availability: "AVAILABLE", permissions: "read-only under the authorized root" });
    expect(provider).toEqual({ id: "dev-1", capabilityClasses: ["CODING", "REPOSITORY_READ"], locality: "LOCAL_DEVICE", availability: "AVAILABLE", permissions: "read-only under the authorized root" });
    expect(provider).not.toHaveProperty("secretRef");
    expect(NTU_LOCALITIES).toContain(provider.locality);
  });

  it("no declared permissions means none (empty string), never an assumed grant", () => {
    expect(ntuCapabilityProviderFromDeviceResource({ id: "d", capabilities: [], availability: "AVAILABLE", permissions: undefined }).permissions).toBe("");
  });

  it("a secretRef must be a reference (env:/keychain:/vault:), never a pasted key", () => {
    for (const ok of ["env:USER_CLAUDE_TOKEN", "keychain:github-user-1", "vault:kv/user/gemini"]) expect(isSecretReference(ok)).toBe(true);
    for (const bad of ["nvapi-AAAABBBBCCCCDDDD", "sk-ant-1234567890abcdef", "Bearer abc.def.ghi", "plain-secret-value", "env:", ""]) expect(isSecretReference(bad)).toBe(false);
  });
});

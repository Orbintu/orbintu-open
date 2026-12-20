import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createRemoteWorkerReasoningProvider, RemoteWorkerModelMismatchError } from "@orbintu/model-gateway";
import { buildRelayApp } from "../src/app.js";

/**
 * CLOUD-MODEL-02 — the real outbound worker (`worker/orbintu_model_worker.py`) against the REAL relay app and the REAL `remote_worker`
 * provider; only vLLM is faked (a loopback HTTP server that records every request body). Skipped visibly when python3 is absent.
 */
const TOKEN = "t".repeat(40);
const MODEL = "Qwen/Qwen3-8B";
const WORKER_FILE = fileURLToPath(new URL("../worker/orbintu_model_worker.py", import.meta.url));
const hasPython = spawnSync("python3", ["--version"]).status === 0;

let cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const c of cleanups.reverse()) await c(); cleanups = []; });

async function relay() {
  const app = await buildRelayApp({ authToken: TOKEN, logger: false });
  await app.listen({ host: "127.0.0.1", port: 0 });
  cleanups.push(() => app.close());
  const addr = app.server.address() as { port: number };
  return `http://127.0.0.1:${addr.port}`;
}

/** Fake vLLM: `/v1/models` lists `served`; chat completions answer `content` as `answerModel`. Records request bodies. */
async function fakeVllm(opts: { served: string[]; content: string; answerModel?: string }) {
  const bodies: Record<string, unknown>[] = [];
  const server: Server = createServer((req, res) => {
    let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      if (req.url === "/v1/models") return res.end(JSON.stringify({ object: "list", data: opts.served.map((id) => ({ id, object: "model" })) }));
      bodies.push(JSON.parse(b) as Record<string, unknown>);
      res.end(JSON.stringify({ id: "c1", model: opts.answerModel ?? MODEL, choices: [{ message: { role: "assistant", content: opts.content }, finish_reason: "stop" }], usage: { prompt_tokens: 30, completion_tokens: 9 } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  cleanups.push(() => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, bodies };
}

function startWorker(relayUrl: string, vllmUrl: string, maxJobs = 1): ChildProcess {
  const child = spawn("python3", [WORKER_FILE, String(maxJobs)], {
    env: { PATH: process.env.PATH ?? "", ORBINTU_MODEL_RELAY_URL: relayUrl, ORBINTU_MODEL_RELAY_TOKEN: TOKEN, ORBINTU_MODEL_NAME: MODEL, VLLM_BASE_URL: vllmUrl, WORKER_ID: "colab-test", WORKER_ACCELERATOR: "A100-SXM4-40GB", WORKER_HEARTBEAT_S: "1" },
    stdio: "ignore",
  });
  cleanups.push(() => { child.kill("SIGTERM"); });
  return child;
}

const provider = (relayUrl: string) => createRemoteWorkerReasoningProvider({ relayUrl, relayToken: TOKEN, model: MODEL, pollIntervalMs: 20, timeoutMs: 15_000 });
const SCHEMA = { name: "UNDERSTANDING", schema: { type: "object", properties: { kind: { type: "string" } }, required: ["kind"] } };

describe.skipIf(!hasPython)("CLOUD-MODEL-02 outbound worker ↔ relay ↔ remote_worker provider", () => {
  it("remote success: thinking disabled + schema-constrained request to vLLM, identity echoed, verified provenance returned", async () => {
    const relayUrl = await relay();
    const vllm = await fakeVllm({ served: [MODEL], content: '{"kind":"UNDERSTANDING"}' });
    startWorker(relayUrl, vllm.url);
    const r = await provider(relayUrl).reason({ prompt: "interpret", responseSchema: SCHEMA, context: { traceId: "need-trace-9" } });
    expect(r.content).toBe('{"kind":"UNDERSTANDING"}');
    // Thinking disabled on the wire, and the schema became constrained generation.
    expect(vllm.bodies[0]).toMatchObject({ model: MODEL, temperature: 0, stream: false, chat_template_kwargs: { enable_thinking: false }, response_format: { type: "json_schema", json_schema: { name: "UNDERSTANDING", strict: true, schema: SCHEMA.schema } } });
    expect(r.metadata?.provenance).toMatchObject({ provider: "REMOTE_WORKER", traceId: "need-trace-9", workerId: "colab-test", servedModel: MODEL, requestedModel: MODEL, modelVerified: true, workerHealthy: true, structuredOutput: "SCHEMA_CONSTRAINED", inputTokens: 30, outputTokens: 9, engine: "vllm", accelerator: "A100-SXM4-40GB" });
  }, 30_000);

  it("CLOUD-MODEL-06 completion budget: no job max_tokens -> none sent (server uses its remaining context); an explicit budget is passed through unchanged", async () => {
    // Observed live on an L4: vLLM served a 4096-token context and rejected the old fixed default max_tokens=4096 with HTTP 400.
    const relayUrl = await relay();
    const vllm = await fakeVllm({ served: [MODEL], content: '{"kind":"UNDERSTANDING"}' });
    startWorker(relayUrl, vllm.url, 2);
    await provider(relayUrl).reason({ prompt: "no budget" });
    await createRemoteWorkerReasoningProvider({ relayUrl, relayToken: TOKEN, model: MODEL, pollIntervalMs: 20, timeoutMs: 15_000, maxTokens: 1024 }).reason({ prompt: "budget" });
    const byPrompt = Object.fromEntries(vllm.bodies.map((b) => [(b.messages as { content: string }[])[0]!.content, b]));
    expect(byPrompt["no budget"]).not.toHaveProperty("max_tokens");
    expect(byPrompt["budget"]).toMatchObject({ max_tokens: 1024 });
  }, 30_000);

  it("model mismatch at start-up (GET /v1/models does not list the model): the worker refuses the job — typed MODEL_MISMATCH at the caller, vLLM never called", async () => {
    const relayUrl = await relay();
    const vllm = await fakeVllm({ served: ["Qwen/Qwen2.5-7B-Instruct"], content: "{}" });
    startWorker(relayUrl, vllm.url);
    const err = await provider(relayUrl).reason({ prompt: "p", responseSchema: SCHEMA }).catch((e) => e);
    expect(err).toBeInstanceOf(RemoteWorkerModelMismatchError);
    expect(err.servedModel).toBe("Qwen/Qwen2.5-7B-Instruct");
    expect(vllm.bodies).toHaveLength(0);
  }, 30_000);

  it("model mismatch in the response envelope (vLLM answered as another model): refused, never returned as this model's answer", async () => {
    const relayUrl = await relay();
    const vllm = await fakeVllm({ served: [MODEL], content: "{}", answerModel: "some/other-model" });
    startWorker(relayUrl, vllm.url);
    expect(await provider(relayUrl).reason({ prompt: "p" }).catch((e) => e)).toBeInstanceOf(RemoteWorkerModelMismatchError);
  }, 30_000);

  it("thinking leaked into the answer despite the switch: the worker refuses it (THINKING_OUTPUT_PRESENT), the caller gets a typed failure", async () => {
    const relayUrl = await relay();
    const vllm = await fakeVllm({ served: [MODEL], content: "<think>hmm</think>{}" });
    startWorker(relayUrl, vllm.url);
    const err = await provider(relayUrl).reason({ prompt: "p" }).catch((e) => e);
    expect(err.name).toBe("RemoteWorkerJobFailedError"); expect(err.workerError).toBe("THINKING_OUTPUT_PRESENT");
  }, 30_000);

  it("the worker refuses a non-loopback model server and a plain-http public relay at start-up", () => {
    const run = (env: Record<string, string>) => spawnSync("python3", [WORKER_FILE, "0"], { env: { PATH: process.env.PATH ?? "", ORBINTU_MODEL_RELAY_TOKEN: TOKEN, ...env }, encoding: "utf8" });
    expect(run({ ORBINTU_MODEL_RELAY_URL: "https://relay.example.com", VLLM_BASE_URL: "http://10.0.0.5:8000/v1" }).stderr).toMatch(/loopback-only/);
    expect(run({ ORBINTU_MODEL_RELAY_URL: "http://relay.example.com", VLLM_BASE_URL: "http://127.0.0.1:8000/v1" }).stderr).toMatch(/must be https/);
  });
});

describe("CLOUD-MODEL-02 docs never drift from the tested worker", () => {
  it("docs/COLAB_MODEL_WORKER.md embeds orbintu_model_worker.py byte-for-byte", () => {
    const doc = readFileSync(fileURLToPath(new URL("../../../docs/COLAB_MODEL_WORKER.md", import.meta.url)), "utf8");
    const file = readFileSync(WORKER_FILE, "utf8");
    const m = /<!-- WORKER:BEGIN -->\n```python\n%%writefile orbintu_model_worker\.py\n([\s\S]*?)```\n<!-- WORKER:END -->/.exec(doc);
    expect(m, "worker block markers").not.toBeNull();
    expect(m![1]).toBe(file);
  });
});

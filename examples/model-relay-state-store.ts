import { createInMemoryJobStore } from "../packages/model-relay/src/index.js";

const store = createInMemoryJobStore();
const now = new Date();

const { job } = store.createJob({
  request_id: "example-request",
  trace_id: "example-trace",
  capability: "reasoning",
  model: "example/model",
  messages: [{ role: "user", content: "Return a short answer." }],
  ttl_ms: 60_000,
}, now);

store.heartbeat({
  workerId: "local-worker",
  model: "example/model",
  servedModels: ["example/model"],
  modelVerified: true,
}, now);

const claimed = store.claimNext({
  workerId: "local-worker",
  leaseMs: 30_000,
}, now);

if (claimed) {
  store.complete(job.id, {
    workerId: "local-worker",
    content: "Example answer",
    requestId: "example-request",
    traceId: "example-trace",
    servedModel: "example/model",
  }, now);
}

console.log(store.getJob(job.id, now).result);

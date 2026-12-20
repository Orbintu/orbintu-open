# ORBINTU Open Architecture

## Boundary

ORBINTU Open is an intentionally scoped distribution of selected ORBINTU
technologies. It is not a source snapshot of the private product and does not
attempt to provide every proprietary runtime dependency.

## Public package

`packages/model-relay` provides an in-memory implementation of the model relay
job state machine.

- `src/store.ts` owns state transitions and lease enforcement.
- `src/types.ts` defines public request, job, result, and worker types.
- `src/errors.ts` defines typed public errors.
- `src/index.ts` is the package entry point.
- `tests/store.test.ts` verifies state behavior.

The store is provider-independent. It does not inspect a person's model,
credentials, or proprietary ORBINTU domain state. It stores and moves opaque
job payloads.

## Persistence

The package is in-memory and process-local by design. Callers that need durable
or distributed jobs must provide their own persistence or broker adapter.

## Excluded proprietary layers

- Production API and web applications
- Tenant and customer data storage
- Authentication providers
- Private deployment infrastructure
- Provider credentials and paid inference routing
- Full ORBI, NTU, and runtime orchestration

# ORBINTU Open

**ORBINTU Open** is the official open-source distribution of selected technologies
from **ORBINTU**, a persistent personal work intelligence platform.

- Product: ORBINTU
- Distribution: ORBINTU Open
- Website: [orbintu.com](https://orbintu.com)
- License: Apache-2.0

## Overview

This repository currently provides a standalone implementation of ORBINTU's
in-memory model-relay job state store. It demonstrates the real job lifecycle,
idempotent submissions, lease-based worker claims, worker heartbeat provenance,
and identity-checked completions.

ORBINTU Open is deliberately scoped. It does not contain the complete proprietary
ORBINTU platform, private tenant infrastructure, customer data, production
deployment configuration, or private orchestration services.

## Available now

- Idempotent model-job submission
- Queued, claimed, running, completed, failed, and expired job states
- Exclusive worker leases with reclaim after expiry
- Worker heartbeat and model verification evidence
- Request and trace identity checks on completion
- Typed state-transition and lease errors
- Standalone TypeScript package and executable example
- Automated unit tests

## Requirements

- Node.js 20 or newer
- npm 10 or newer

## Installation

```bash
npm install
npm run build
```

## Quick start

```bash
npm run example
```

The example creates a job, records a verified worker, claims the job, and
completes it with provenance.

## Tests

```bash
npm test
npm run typecheck
npm run build
npm run audit
```

## Architecture

The public edition is intentionally small:

```text
examples/
  model-relay-state-store.ts
packages/
  model-relay/
    src/
      store.ts
      types.ts
      errors.ts
      index.ts
    tests/
```

See [ARCHITECTURE.md](ARCHITECTURE.md) for the package boundary and
[ROADMAP.md](ROADMAP.md) for planned expansion.

## Proprietary functionality excluded

The complete ORBINTU platform may include private services and infrastructure,
including tenant management, production databases, API gateways, worker
orchestration, provider credentials, evaluation backends, and user-facing
applications. These are not implemented or reconstructed in this repository.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Security

See [SECURITY.md](SECURITY.md). Do not report vulnerabilities through public
issues.

## License

Apache-2.0. See [LICENSE](LICENSE).

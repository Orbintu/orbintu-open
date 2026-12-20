# Contributing to ORBINTU Open

## Development setup

```bash
npm install
npm test
npm run typecheck
npm run build
```

## Pull requests

- Keep changes small and focused.
- Add tests for behavioral changes.
- Do not add private infrastructure endpoints or credentials.
- Do not include personal or customer data.
- Run build, typecheck, tests, and dependency audit locally.
- Update documentation when public behavior changes.

## Public-source boundary

Only publish code that is authorized for the Apache-2.0 distribution. Keep
production credentials, tenant identifiers, private deployment configuration,
and proprietary runtime orchestration in the private repository.

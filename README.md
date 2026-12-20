# orbintu-open

Open-source edition of ORBINTU, a privacy-first personal work intelligence platform.

This repository contains a 25% source-code subset selected deterministically from
the private ORBINTU repository. Files were selected by sorting tracked source files
and keeping every fourth file, preserving their original relative paths.

## Repository layout

- `apps/` — application source in the private repository
- `packages/` — reusable packages and source modules
- `docs/` — architecture and contribution documentation
- `examples/` — usage examples
- `tests/` — test-only entry points and fixtures

The subset is not guaranteed to build independently: the private repository may
contain supporting files outside this release set.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

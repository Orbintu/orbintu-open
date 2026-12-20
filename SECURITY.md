# Security Policy

## Reporting

Report vulnerabilities privately through GitHub private vulnerability reporting
for `Orbintu/orbintu-open`.

Include affected files, reproduction steps, impact, and any relevant logs.
Do not publish secrets or vulnerable details in public issues or pull requests.

## Security expectations

- Never commit API keys, tokens, passwords, private keys, or customer data.
- Keep live provider credentials outside the repository.
- Validate untrusted input at public package boundaries.
- Rotate a credential immediately if it is exposed.
- Review dependency updates and security advisories before release.

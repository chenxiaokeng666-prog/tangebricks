# Identity Federation & Enterprise SSO (`@tangebricks/identity-federation`)

Enterprise SSO, SAML/OIDC login, and SCIM directory sync.

- Tier: beta (`evidence/brick-tiers.json`).
- Routes: `/api/sso` (the prefixes in `brick.manifest.json`).
- Migrations: 2 files in `migrations/`, listed in `brick.manifest.json`.

## Install

```sh
npm install @tangebricks/identity-federation
```

The published package exports built JavaScript and type declarations from `dist/`; `src/` ships beside it for
reading. See [Using bricks outside the monorepo](../../docs/using-bricks-outside-the-monorepo.md) for mounting a brick
in your own Worker and applying its migrations.

Apache-2.0: see `LICENSE` and `NOTICE`.

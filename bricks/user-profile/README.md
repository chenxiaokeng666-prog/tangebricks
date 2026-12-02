# User Profile & Preferences (`@tangebricks/user-profile`)

User profiles, avatars, locale, and theme settings.

- Tier: beta (`evidence/brick-tiers.json`).
- Routes: `/api/me`, `/api/users` (the prefixes in `brick.manifest.json`).
- Migrations: 1 file in `migrations/`, listed in `brick.manifest.json`.

## Install

```sh
npm install @tangebricks/user-profile
```

The published package exports built JavaScript and type declarations from `dist/`; `src/` ships beside it for
reading. See [Using bricks outside the monorepo](../../docs/using-bricks-outside-the-monorepo.md) for mounting a brick
in your own Worker and applying its migrations.

Apache-2.0: see `LICENSE` and `NOTICE`.

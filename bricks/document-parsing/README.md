# Document Parsing & Structured Extraction (`@tangebricks/document-parsing`)

OCR, markdown chunking, and structured JSON extraction.

- Tier: beta (`evidence/brick-tiers.json`).
- Routes: `/api/docs` (the prefixes in `brick.manifest.json`).
- Migrations: 1 file in `migrations/`, listed in `brick.manifest.json`.

## Install

```sh
npm install @tangebricks/document-parsing
```

The published package exports built JavaScript and type declarations from `dist/`; `src/` ships beside it for
reading. See [Using bricks outside the monorepo](../../docs/using-bricks-outside-the-monorepo.md) for mounting a brick
in your own Worker and applying its migrations.

Apache-2.0: see `LICENSE` and `NOTICE`.

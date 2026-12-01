-- core-auth 0002 (story 6.18): passkeys, the table of @better-auth/passkey (Better Auth's passkey plugin), for D1.
--
-- One row per registered passkey (a WebAuthn credential): its public key (no secret is stored), the signature counter
-- and backup state as Better Auth records them. Global like the other identity tables. A passkey belongs to exactly one
-- user (credentialID is UNIQUE, which Better Auth's own schema leaves to an index), and goes with its user.

CREATE TABLE IF NOT EXISTS "passkey" (
  "id" text NOT NULL PRIMARY KEY,
  "name" text,
  "publicKey" text NOT NULL,
  "userId" text NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
  "credentialID" text NOT NULL UNIQUE,
  "counter" integer NOT NULL,
  "deviceType" text NOT NULL,
  "backedUp" integer NOT NULL,
  "transports" text,
  "createdAt" date,
  "aaguid" text
);

CREATE INDEX IF NOT EXISTS "passkey_userId_idx" ON "passkey" ("userId");

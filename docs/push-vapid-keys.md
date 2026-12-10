# Push: Studio's VAPID keys

Studio signs its web pushes with a VAPID key pair (RFC 8292). It reads three values:

| Name | Kind | Value |
|---|---|---|
| `VAPID_PRIVATE_KEY` | secret | base64url of the 32-byte P-256 private scalar. Set only with `wrangler secret put` |
| `VAPID_PUBLIC_KEY` | plain var | base64url of the 65-byte uncompressed P-256 public point. Browsers subscribe with it |
| `VAPID_SUBJECT` | plain var | the contact push services see: `mailto:you@example.com` or an `https:` URL |

The private key lives only in the Worker's secret. It is never in `wrangler.jsonc`, the repository, a response, a log
line or the web bundle. Tests check the bundle and the repository for it.

## The hosted Studio: you make the pair

Do this once, before the phone check, on your own machine. The loop never sees or stores this private key.

1. Make the pair into a folder outside the repository (the script refuses a folder inside it, and prints only the public
   key). From the repository root:

   ```sh
   pnpm vapid:keys --state-dir "$HOME/tangebricks-vapid/hosted"
   ```

2. Set the private key as a secret. From `apps/studio-api`:

   ```sh
   pnpm exec wrangler secret put VAPID_PRIVATE_KEY < "$HOME/tangebricks-vapid/hosted/vapid-private-key.txt"
   ```

3. Set `VAPID_PUBLIC_KEY` (the line the script printed) and `VAPID_SUBJECT` as plain vars of the hosted deploy, either in
   the `vars` block of its wrangler config or with `--var NAME:value` on `wrangler deploy`. A var set only in the
   dashboard is removed by the next `wrangler deploy`.

4. Keep `vapid-private-key.txt` somewhere safe, or delete it once the secret is set. Without it you can't move the same
   pair to another Worker, but you can always make a new pair (see Rotation).

## Temporary test deploys and local runs

- **A live test deploy** makes a fresh pair per run with the same script, into that run's state folder outside the
  repository, and sets it on the temporary Worker. The pair is discarded at teardown.
- **Local dev:** run the script into a folder outside the repository and copy the three values into
  `apps/studio-api/.dev.vars` (gitignored; see `.dev.vars.example`). Without them push is simply off.
- **e2e and studio-api tests** make a new pair on every run. No private key value is committed.

## When a key is wrong or missing

Studio checks the three values once: the public key must be a P-256 point, the private key must be 32 bytes and match
it (one sign and verify), and the subject must be `mailto:` or `https:`. If anything is wrong, push is off: Studio logs
one warning naming the problem (never a key), the public-key route and subscribe answer 503 `PUSH_NOT_CONFIGURED`, and
the rest of the API keeps serving.

## Rotation

The key id is the first 16 hex characters of sha256(public key), and every push subscription stores the key id it was
made with. To rotate, make a new pair into a new folder and set all three values again. Subscriptions made with the old
key can't be pushed to with the new one (the sender skips rows with another key id), and each browser re-subscribes on
its next sign-in, when it sees the key id has changed.

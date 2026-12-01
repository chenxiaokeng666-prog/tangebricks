// Story 6.18: a software WebAuthn authenticator for tests and the live drill. It does what a platform authenticator does,
// with WebCrypto only (so the same file runs in workerd and in Node): one ES256 (P-256) key pair per credential, a
// registration response with "none" attestation and an assertion signed over authenticatorData || sha256(clientDataJSON).
// The server's verification (SimpleWebAuthn inside @better-auth/passkey) is real; only the authenticator is simulated.
//
// It holds private keys in memory only (never logged, never written). Test tooling, not shipped in any Worker.

/** The parts of PublicKeyCredentialCreationOptionsJSON this authenticator reads. */
export interface CreationOptionsJSON {
  challenge: string;
  rp: { id?: string; name?: string };
  user: { id: string; name: string; displayName?: string };
  excludeCredentials?: Array<{ id: string }>;
}

/** The parts of PublicKeyCredentialRequestOptionsJSON this authenticator reads. */
export interface RequestOptionsJSON {
  challenge: string;
  rpId?: string;
  allowCredentials?: Array<{ id: string }>;
}

export interface RegistrationResponseJSON {
  id: string;
  rawId: string;
  type: "public-key";
  response: { clientDataJSON: string; attestationObject: string; transports: string[] };
  clientExtensionResults: Record<string, never>;
  authenticatorAttachment: "platform";
}

export interface AuthenticationResponseJSON {
  id: string;
  rawId: string;
  type: "public-key";
  response: { clientDataJSON: string; authenticatorData: string; signature: string; userHandle?: string };
  clientExtensionResults: Record<string, never>;
  authenticatorAttachment: "platform";
}

/** A WebCrypto key (named through the API, so the file type-checks under the Workers types and Node's alike). */
type Key = Parameters<typeof crypto.subtle.sign>[1];
type KeyPair = { privateKey: Key; publicKey: Key };

interface Credential {
  id: Uint8Array;
  rpId: string;
  userHandle: string;
  keys: KeyPair;
  counter: number;
}

const encoder = new TextEncoder();

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64url(text: string): Uint8Array {
  const padded = text.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((text.length + 3) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out: Uint8Array<ArrayBuffer> = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", data));
}

// ---- a minimal CBOR encoder: unsigned and negative integers, byte strings, text strings and maps (all WebAuthn needs)
function cborHead(major: number, value: number): Uint8Array {
  if (value < 24) return Uint8Array.of((major << 5) | value);
  if (value < 0x100) return Uint8Array.of((major << 5) | 24, value);
  if (value < 0x10000) return Uint8Array.of((major << 5) | 25, value >> 8, value & 0xff);
  return Uint8Array.of((major << 5) | 26, (value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff);
}
type Cbor = number | string | Uint8Array | Map<number | string, Cbor>;
function cbor(value: Cbor): Uint8Array {
  if (typeof value === "number") return value >= 0 ? cborHead(0, value) : cborHead(1, -1 - value);
  if (typeof value === "string") {
    const bytes = encoder.encode(value);
    return concat(cborHead(3, bytes.length), bytes);
  }
  if (value instanceof Uint8Array) return concat(cborHead(2, value.length), value);
  const parts: Uint8Array[] = [cborHead(5, value.size)];
  for (const [k, v] of value) parts.push(cbor(k), cbor(v));
  return concat(...parts);
}

/** An ECDSA signature as WebCrypto gives it (r || s, 32 bytes each) in the DER form WebAuthn carries. */
function derSignature(raw: Uint8Array): Uint8Array {
  const integer = (bytes: Uint8Array) => {
    let start = 0;
    while (start < bytes.length - 1 && bytes[start] === 0) start++;
    let body = bytes.slice(start);
    if (body[0]! & 0x80) body = concat(Uint8Array.of(0), body);
    return concat(Uint8Array.of(0x02, body.length), body);
  };
  const r = integer(raw.slice(0, 32));
  const s = integer(raw.slice(32, 64));
  return concat(Uint8Array.of(0x30, r.length + s.length), r, s);
}

const FLAG_UP = 0x01;
const FLAG_UV = 0x04;
const FLAG_BE = 0x08;
const FLAG_BS = 0x10;
const FLAG_AT = 0x40;

function counterBytes(counter: number): Uint8Array {
  return Uint8Array.of((counter >>> 24) & 0xff, (counter >>> 16) & 0xff, (counter >>> 8) & 0xff, counter & 0xff);
}

export interface SoftwareAuthenticatorOptions {
  /** Whether the authenticator verifies its user (the UV flag). Default true. */
  userVerification?: boolean;
  /** Whether credentials are synced passkeys (backup eligible and backed up). Default true. */
  backedUp?: boolean;
}

/** A software authenticator holding the credentials it created. */
export class SoftwareAuthenticator {
  private readonly credentials: Credential[] = [];
  private readonly userVerification: boolean;
  private readonly backedUp: boolean;

  constructor(options: SoftwareAuthenticatorOptions = {}) {
    this.userVerification = options.userVerification ?? true;
    this.backedUp = options.backedUp ?? true;
  }

  private flags(extra: number): number {
    return FLAG_UP | (this.userVerification ? FLAG_UV : 0) | (this.backedUp ? FLAG_BE | FLAG_BS : 0) | extra;
  }

  /** navigator.credentials.create() for `options`, as the page at `origin` would call it. */
  async create(options: CreationOptionsJSON, origin: string, extra: { credentialId?: Uint8Array } = {}): Promise<RegistrationResponseJSON> {
    const rpId = options.rp.id ?? new URL(origin).hostname;
    const id = extra.credentialId ?? crypto.getRandomValues(new Uint8Array(16));
    const keys = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as KeyPair;
    const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
    const coseKey = new Map<number, Cbor>([
      [1, 2], // kty: EC2
      [3, -7], // alg: ES256
      [-1, 1], // crv: P-256
      [-2, fromBase64url(jwk.x!)],
      [-3, fromBase64url(jwk.y!)],
    ]);
    const credential: Credential = { id, rpId, userHandle: options.user.id, keys, counter: 0 };
    const authData = concat(
      await sha256(encoder.encode(rpId)),
      Uint8Array.of(this.flags(FLAG_AT)),
      counterBytes(credential.counter),
      new Uint8Array(16), // AAGUID: all zero, as privacy-preserving platforms report it
      Uint8Array.of(id.length >> 8, id.length & 0xff),
      id,
      cbor(coseKey),
    );
    const clientDataJSON = encoder.encode(JSON.stringify({ type: "webauthn.create", challenge: options.challenge, origin, crossOrigin: false }));
    const attestationObject = cbor(
      new Map<string, Cbor>([
        ["fmt", "none"],
        ["attStmt", new Map()],
        ["authData", authData],
      ]),
    );
    this.credentials.push(credential);
    return {
      id: base64url(id),
      rawId: base64url(id),
      type: "public-key",
      response: { clientDataJSON: base64url(clientDataJSON), attestationObject: base64url(attestationObject), transports: ["internal"] },
      clientExtensionResults: {},
      authenticatorAttachment: "platform",
    };
  }

  /**
   * navigator.credentials.get() for `options`, as the page at `origin` would call it: the newest credential for the rpId
   * that `allowCredentials` admits (any, for a discoverable sign-in). `origin` and `rpId` can be overridden to play a
   * phishing page; the signature is always made with the credential's real key.
   */
  async get(options: RequestOptionsJSON, origin: string, extra: { rpId?: string } = {}): Promise<AuthenticationResponseJSON> {
    const rpId = extra.rpId ?? options.rpId ?? new URL(origin).hostname;
    const allowed = new Set((options.allowCredentials ?? []).map((c) => c.id));
    const credential = [...this.credentials]
      .reverse()
      .find((c) => (extra.rpId !== undefined || c.rpId === rpId) && (allowed.size === 0 || allowed.has(base64url(c.id))));
    if (!credential) throw new Error("no credential for this relying party");
    credential.counter += 1;
    const authenticatorData = concat(await sha256(encoder.encode(rpId)), Uint8Array.of(this.flags(0)), counterBytes(credential.counter));
    const clientDataJSON = encoder.encode(JSON.stringify({ type: "webauthn.get", challenge: options.challenge, origin, crossOrigin: false }));
    const signed = concat(authenticatorData, await sha256(clientDataJSON));
    const raw = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, credential.keys.privateKey, signed));
    return {
      id: base64url(credential.id),
      rawId: base64url(credential.id),
      type: "public-key",
      response: {
        clientDataJSON: base64url(clientDataJSON),
        authenticatorData: base64url(authenticatorData),
        signature: base64url(derSignature(raw)),
        userHandle: credential.userHandle,
      },
      clientExtensionResults: {},
      authenticatorAttachment: "platform",
    };
  }

  /** How many credentials this authenticator holds. */
  get size(): number {
    return this.credentials.length;
  }
}

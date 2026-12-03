/** Gateway-signed process record, as the API attaches it to the readings. */
export interface SignedRecord {
  /** `ES256`: ECDSA over P-256 with SHA-256. */
  algorithm: string;
  /** `b64url(claims).b64url(signature).b64url(public JWK)`. */
  token: string;
}

export interface RecordClaims {
  v: number | null;
  batchId: string | null;
  digest: string | null;
  rows: number | null;
  issuedAtMs: number | null;
}

export type SignatureState = "none" | "checking" | "verified" | "invalid";

export interface SignatureCheck {
  state: SignatureState;
  claims: RecordClaims | null;
  /** Why the token did not verify, or null when it did. */
  reason: string | null;
}

const EMPTY: SignatureCheck = { state: "none", claims: null, reason: null };

function decodeBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function decodeJson<T>(value: string): T {
  return JSON.parse(new TextDecoder().decode(decodeBase64Url(value))) as T;
}

function invalid(reason: string, claims: RecordClaims | null = null): SignatureCheck {
  return { state: "invalid", claims, reason };
}

function claimsOf(value: Partial<RecordClaims>): RecordClaims {
  return {
    v: typeof value.v === "number" ? value.v : null,
    batchId: typeof value.batchId === "string" ? value.batchId : null,
    digest: typeof value.digest === "string" ? value.digest : null,
    rows: typeof value.rows === "number" ? value.rows : null,
    issuedAtMs: typeof value.issuedAtMs === "number" ? value.issuedAtMs : null,
  };
}

/**
 * Verify the token offline with the public key it carries.
 *
 * The signature covers the base64url claims string exactly as transmitted, not
 * a re-serialised copy, so the check imports the same bytes the gateway signed.
 */
export async function verifySignedRecord(
  record: SignedRecord | null | undefined,
): Promise<SignatureCheck> {
  if (!record?.token) return EMPTY;
  const parts = record.token.split(".");
  if (parts.length !== 3) return invalid("The token is not claims.signature.key");
  const [claimsPart, signaturePart, keyPart] = parts;

  let claims: RecordClaims;
  let jwk: JsonWebKey;
  try {
    claims = claimsOf(decodeJson<Partial<RecordClaims>>(claimsPart));
    jwk = decodeJson<JsonWebKey>(keyPart);
  } catch {
    return invalid("The token payload is not readable");
  }
  if (jwk.kty !== "EC" || jwk.crv !== "P-256" || !jwk.x || !jwk.y) {
    return invalid("The token does not carry a P-256 public key", claims);
  }
  if (!globalThis.crypto?.subtle) {
    return invalid("This browser cannot verify signatures here", claims);
  }

  try {
    const key = await crypto.subtle.importKey(
      "jwk",
      { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y },
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    const valid = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      decodeBase64Url(signaturePart),
      new TextEncoder().encode(claimsPart),
    );
    return valid
      ? { state: "verified", claims, reason: null }
      : invalid("The signature does not match the claims", claims);
  } catch {
    return invalid("The signature could not be checked", claims);
  }
}

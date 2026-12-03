//! Gateway-signed process record.
//!
//! The brief locks an ECDSA P-256 issuer key on the gateway, and a token whose
//! public key travels inside it so a buyer can verify the record offline. The
//! token is `b64url(claims) . b64url(signature) . b64url(public JWK)`, and the
//! signature covers the base64url claims string exactly as written (never a
//! re-serialised JSON body).
//!
//! The signing key is read from `SAFEHEAP_CERT_SIGNING_KEY` as a PKCS#8 PEM.
//! Without one, the API generates a process-local key at boot: that is honest
//! for a preview, but a restart invalidates old tokens, so a real deployment
//! must set the variable.

use p256::ecdsa::{Signature, SigningKey, VerifyingKey, signature::Signer};
use p256::pkcs8::DecodePrivateKey;
use rand::{RngCore, rngs::OsRng};
use serde::Serialize;
use serde_json::{Value, json};

const SIGNING_KEY_ENV: &str = "SAFEHEAP_CERT_SIGNING_KEY";
const ALGORITHM: &str = "ES256";

/// The token a buyer can verify without an account or an API call.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SignedRecord {
    /// `ES256`: ECDSA over P-256 with SHA-256.
    pub algorithm: &'static str,
    /// `b64url(claims).b64url(signature).b64url(public JWK)`.
    pub token: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CertificateClaims {
    v: u32,
    batch_id: String,
    digest: String,
    rows: usize,
    issued_at_ms: i64,
}

/// Holds the gateway's P-256 signing key.
#[derive(Clone)]
pub struct RecordSigner {
    key: SigningKey,
}

impl RecordSigner {
    /// Load the configured gateway key, or fall back to a process-local key.
    pub fn from_env() -> Self {
        if let Some(pem) = std::env::var(SIGNING_KEY_ENV)
            .ok()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
        {
            match SigningKey::from_pkcs8_pem(&pem) {
                Ok(key) => return Self { key },
                Err(err) => {
                    tracing::warn!(
                        error = %err,
                        "{SIGNING_KEY_ENV} is not a valid PKCS#8 P-256 key; using a process-local key"
                    );
                }
            }
        } else {
            tracing::warn!(
                "{SIGNING_KEY_ENV} is unset; process record signatures will change on restart"
            );
        }
        Self::random()
    }

    /// A fresh key, used by tests and by a preview server with no configured key.
    pub fn random() -> Self {
        // p256 0.14 uses rand_core 0.9, while this crate's `rand` is 0.8, so
        // fill the scalar ourselves instead of mixing the two RNG traits.
        for _ in 0..16 {
            let mut bytes = [0u8; 32];
            OsRng.fill_bytes(&mut bytes);
            let field = p256::FieldBytes::from(bytes);
            if let Ok(key) = SigningKey::from_bytes(&field) {
                return Self { key };
            }
        }
        panic!("could not generate a P-256 signing key");
    }

    /// Sign the exact claims string, with the public JWK appended to the token
    /// so the buyer does not need to be told which key to trust.
    pub fn sign(
        &self,
        batch_id: &str,
        digest: &str,
        rows: usize,
        issued_at_ms: i64,
    ) -> SignedRecord {
        let claims = CertificateClaims {
            v: 1,
            batch_id: batch_id.to_string(),
            digest: digest.to_string(),
            rows,
            issued_at_ms,
        };
        let claims_json = serde_json::to_vec(&claims).unwrap_or_default();
        let claims_b64 = base64url(&claims_json);
        let signature: Signature = self.key.sign(claims_b64.as_bytes());
        let signature_b64 = base64url(signature.to_bytes().as_slice());
        let jwk = public_jwk(&self.key.verifying_key());
        let jwk_json = serde_json::to_vec(&jwk).unwrap_or_default();
        SignedRecord {
            algorithm: ALGORITHM,
            token: format!("{claims_b64}.{signature_b64}.{}", base64url(&jwk_json)),
        }
    }
}

/// Build the public JWK a browser imports with WebCrypto.
fn public_jwk(key: &VerifyingKey) -> Value {
    let point = key.to_sec1_point(false);
    let x = point
        .x()
        .map(|value| base64url(value.as_slice()))
        .unwrap_or_default();
    let y = point
        .y()
        .map(|value| base64url(value.as_slice()))
        .unwrap_or_default();
    json!({ "kty": "EC", "crv": "P-256", "x": x, "y": y })
}

/// base64url without padding, as the token format expects.
pub fn base64url(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = chunk.get(1).copied().unwrap_or(0) as u32;
        let b2 = chunk.get(2).copied().unwrap_or(0) as u32;
        let value = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((value >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((value >> 12) & 0x3f) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((value >> 6) & 0x3f) as usize] as char);
        }
        if chunk.len() > 2 {
            out.push(TABLE[(value & 0x3f) as usize] as char);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use p256::ecdsa::signature::Verifier;

    fn decode(value: &str) -> Vec<u8> {
        let mut out = Vec::new();
        let mut buffer: u32 = 0;
        let mut bits = 0;
        for byte in value.bytes() {
            let digit = match byte {
                b'A'..=b'Z' => byte - b'A',
                b'a'..=b'z' => byte - b'a' + 26,
                b'0'..=b'9' => byte - b'0' + 52,
                b'-' => 62,
                b'_' => 63,
                _ => continue,
            } as u32;
            buffer = (buffer << 6) | digit;
            bits += 6;
            while bits >= 8 {
                bits -= 8;
                out.push(((buffer >> bits) & 0xff) as u8);
            }
            buffer &= (1 << bits) - 1;
        }
        out
    }

    #[test]
    fn the_embedded_public_key_verifies_the_signed_claims() {
        let signer = RecordSigner::random();
        let record = signer.sign(
            "POLLACHI-2026-11-B04",
            &"a".repeat(64),
            27,
            1_763_971_200_000,
        );
        let parts: Vec<&str> = record.token.split('.').collect();
        assert_eq!(parts.len(), 3, "claims.signature.jwk");
        assert_eq!(record.algorithm, "ES256");

        let claims = decode(parts[0]);
        let signature = decode(parts[1]);
        assert_eq!(base64url(&claims), parts[0], "claims round trip");
        assert_eq!(base64url(&signature), parts[1], "signature round trip");
        let jwk: Value = serde_json::from_slice(&decode(parts[2])).expect("jwk json");
        let x = decode(jwk["x"].as_str().expect("x"));
        let y = decode(jwk["y"].as_str().expect("y"));
        let mut point = vec![4u8];
        point.extend_from_slice(&x);
        point.extend_from_slice(&y);
        let key = VerifyingKey::from_sec1_bytes(&point).expect("sec1 point");
        assert_eq!(
            &key,
            signer.key.verifying_key(),
            "jwk must be the signer key"
        );
        let signature = Signature::from_slice(&signature).expect("signature");
        // The brief signs the base64url claims string, not the decoded JSON.
        key.verify(parts[0].as_bytes(), &signature)
            .expect("the token must verify against its own public key");
    }

    #[test]
    fn claims_carry_the_batch_digest_and_row_count() {
        let signer = RecordSigner::random();
        let record = signer.sign("BATCH-1", "deadbeef", 3, 42);
        let claims = decode(record.token.split('.').next().unwrap());
        let value: Value = serde_json::from_slice(&claims).expect("claims json");
        assert_eq!(value["batchId"], "BATCH-1");
        assert_eq!(value["digest"], "deadbeef");
        assert_eq!(value["rows"], 3);
        assert_eq!(value["v"], 1);
    }
}

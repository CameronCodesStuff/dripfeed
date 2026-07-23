// Verifies a Firebase Auth ID token sent from the frontend as
// `Authorization: Bearer <idToken>`, without the Node-only firebase-admin SDK.
// Uses Google's JWK endpoint (plain importable public keys) rather than the
// x509 cert endpoint, so no ASN.1/DER parsing is needed.

const JWK_URL =
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";

let jwkCache = { keys: null, expiresAt: 0 };

function base64urlToArrayBuffer(b64url) {
  const pad = (4 - (b64url.length % 4)) % 4;
  const b64 = b64url.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat(pad);
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

function decodeJwtSegment(seg) {
  return JSON.parse(new TextDecoder().decode(base64urlToArrayBuffer(seg)));
}

async function getJwks() {
  if (jwkCache.keys && jwkCache.expiresAt > Date.now()) return jwkCache.keys;
  const res = await fetch(JWK_URL);
  const { keys } = await res.json();
  const cacheControl = res.headers.get("cache-control") || "";
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/);
  const ttl = maxAgeMatch ? parseInt(maxAgeMatch[1], 10) * 1000 : 3600_000;
  jwkCache = { keys, expiresAt: Date.now() + ttl };
  return keys;
}

async function verifyFirebaseIdToken(idToken, projectId) {
  const parts = idToken.split(".");
  if (parts.length !== 3) throw new Error("Malformed token");
  const [headerB64, payloadB64, sigB64] = parts;
  const header = decodeJwtSegment(headerB64);
  const payload = decodeJwtSegment(payloadB64);

  const now = Math.floor(Date.now() / 1000);
  if (payload.aud !== projectId) throw new Error("Wrong audience");
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) throw new Error("Wrong issuer");
  if (payload.exp < now) throw new Error("Token expired");
  if (!payload.sub) throw new Error("Missing subject");

  const keys = await getJwks();
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) throw new Error("Unknown signing key");

  const key = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"]
  );

  const valid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    base64urlToArrayBuffer(sigB64),
    new TextEncoder().encode(`${headerB64}.${payloadB64}`)
  );
  if (!valid) throw new Error("Bad signature");

  return { uid: payload.sub, email: payload.email };
}

module.exports = { verifyFirebaseIdToken };

// Pure Web Crypto Web Push delivery (RFC 8291 aes128gcm + RFC 8292 VAPID ES256).
// Runs in the default Convex V8 runtime with zero Node-only dependencies.

const TEXT_ENCODER = new TextEncoder();
const MAX_ENDPOINT_LENGTH = 2048;
const MAX_PLAINTEXT_BYTES = 3_500;
const RECORD_SIZE = 4096;
const VAPID_EXPIRY_SECONDS = 12 * 60 * 60;
const DEFAULT_TTL_SECONDS = 300;

export type PushSubscriptionData = {
  endpoint: string;
  p256dh: string;
  auth: string;
};

export type VapidConfig = {
  publicKey: string;
  privateKey: string;
  subject: string;
};

export type PushNotificationPayload = {
  title: string;
  body: string;
  tag: string;
  url: string;
  roomId: string;
  kind: "transaction" | "agreement_open" | "agreement_bounced";
};

function copyBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function base64UrlDecode(value: string): Uint8Array<ArrayBuffer> | null {
  if (!value || !/^[A-Za-z0-9_-]+=*$/.test(value)) return null;
  const unpadded = value.replace(/=+$/g, "");
  if (unpadded.length % 4 === 1) return null;
  const standard = unpadded.replace(/-/g, "+").replace(/_/g, "/");
  const padded = standard + "=".repeat((4 - (standard.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

/** Validates an uncompressed 65-byte P-256 public key (0x04 || X || Y) encoded as base64url. */
export function isValidP256PublicKey(value: string): boolean {
  const bytes = base64UrlDecode(value);
  return bytes !== null && bytes.byteLength === 65 && bytes[0] === 0x04;
}

/** Validates a raw 32-byte P-256 private scalar encoded as base64url. */
export function isValidVapidPrivateKey(value: string): boolean {
  const bytes = base64UrlDecode(value);
  return bytes !== null && bytes.byteLength === 32;
}

/** Validates a 16-byte Web Push auth secret encoded as base64url. */
export function isValidAuthSecret(value: string): boolean {
  const bytes = base64UrlDecode(value);
  return bytes !== null && bytes.byteLength === 16;
}

/** Validates a VAPID subject (RFC 8292: mailto: or https: URI). */
export function isValidVapidSubject(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 256) return false;
  if (trimmed.startsWith("mailto:")) return trimmed.includes("@");
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" && parsed.hostname.includes(".");
  } catch {
    return false;
  }
}

function isDisallowedHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.+$/g, "");
  if (!host.includes(".")) return true;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return true;
  }
  // Reject IPv6 literals (Web Push services use public HTTPS hostnames).
  if (host.startsWith("[") || host.includes(":")) return true;
  // Reject IPv4 literals (especially private/loopback/link-local ranges).
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    const octets = ipv4Match.slice(1).map(Number);
    if (octets.some((octet) => octet > 255)) return true;
    const [a, b] = octets as [number, number, number, number];
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return true;
    }
  }
  return false;
}

/** Validates a browser PushSubscription endpoint URL (HTTPS, public host, bounded length). */
export function isValidPushEndpoint(endpoint: string): boolean {
  if (!endpoint || endpoint.length > MAX_ENDPOINT_LENGTH) return false;
  try {
    const parsed = new URL(endpoint);
    if (parsed.protocol !== "https:") return false;
    if (parsed.username || parsed.password) return false;
    if (isDisallowedHost(parsed.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

async function hmacSha256(keyBytes: Uint8Array, message: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey(
    "raw",
    copyBytes(keyBytes),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, copyBytes(message));
  return new Uint8Array(signature);
}

/** Builds an RFC 8292 `Authorization: vapid t=..., k=...` header signed with ES256. */
export async function buildVapidAuthHeader(options: {
  endpoint: string;
  publicKey: string;
  privateKey: string;
  subject: string;
  nowSeconds?: number;
}): Promise<string> {
  const publicBytes = base64UrlDecode(options.publicKey);
  if (publicBytes?.byteLength !== 65 || publicBytes[0] !== 0x04) {
    throw new Error("Invalid VAPID public key.");
  }
  if (!isValidVapidPrivateKey(options.privateKey)) {
    throw new Error("Invalid VAPID private key.");
  }
  const aud = new URL(options.endpoint).origin;
  const nowSeconds = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(TEXT_ENCODER.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const payload = base64UrlEncode(
    TEXT_ENCODER.encode(
      JSON.stringify({
        aud,
        exp: nowSeconds + VAPID_EXPIRY_SECONDS,
        sub: options.subject
      })
    )
  );
  const signingInput = `${header}.${payload}`;
  const signingKey = await crypto.subtle.importKey(
    "jwk",
    {
      kty: "EC",
      crv: "P-256",
      x: base64UrlEncode(publicBytes.subarray(1, 33)),
      y: base64UrlEncode(publicBytes.subarray(33, 65)),
      d: options.privateKey.replace(/=+$/g, ""),
      ext: true
    },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"]
  );
  const signatureBuffer = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    signingKey,
    TEXT_ENCODER.encode(signingInput)
  );
  const signature = base64UrlEncode(new Uint8Array(signatureBuffer));
  return `vapid t=${signingInput}.${signature}, k=${options.publicKey.replace(/=+$/g, "")}`;
}

/**
 * Encrypts a push message payload according to RFC 8291 (`aes128gcm` content encoding)
 * and RFC 8188 (Encrypted Content-Encoding for HTTP).
 */
export async function encryptWebPushPayload(
  plaintext: Uint8Array,
  uaPublicKeyBase64Url: string,
  authSecretBase64Url: string,
  overrides?: {
    salt?: Uint8Array;
    ephemeralKeyPair?: CryptoKeyPair;
  }
): Promise<Uint8Array<ArrayBuffer>> {
  if (plaintext.byteLength > MAX_PLAINTEXT_BYTES) {
    throw new Error("Push payload exceeds maximum size.");
  }
  const uaPublicBytes = base64UrlDecode(uaPublicKeyBase64Url);
  const authSecret = base64UrlDecode(authSecretBase64Url);
  if (uaPublicBytes?.byteLength !== 65 || uaPublicBytes[0] !== 0x04) {
    throw new Error("Invalid subscription p256dh key.");
  }
  if (authSecret?.byteLength !== 16) {
    throw new Error("Invalid subscription auth secret.");
  }

  const ephemeral =
    overrides?.ephemeralKeyPair ??
    (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]));
  const asPublicBytes = new Uint8Array(await crypto.subtle.exportKey("raw", ephemeral.publicKey));
  const uaPublicKey = await crypto.subtle.importKey(
    "raw",
    uaPublicBytes,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    []
  );
  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "ECDH", public: uaPublicKey }, ephemeral.privateKey, 256)
  );

  const salt = overrides?.salt ? copyBytes(overrides.salt) : crypto.getRandomValues(new Uint8Array(16));
  const keyInfo = concatBytes(TEXT_ENCODER.encode("WebPush: info\0"), uaPublicBytes, asPublicBytes);
  const prkKey = await hmacSha256(authSecret, ecdhSecret);
  const ikm = await hmacSha256(prkKey, concatBytes(keyInfo, new Uint8Array([0x01])));

  const prk = await hmacSha256(salt, ikm);
  const cekInfo = TEXT_ENCODER.encode("Content-Encoding: aes128gcm\0");
  const cek = (await hmacSha256(prk, concatBytes(cekInfo, new Uint8Array([0x01])))).subarray(0, 16);
  const nonceInfo = TEXT_ENCODER.encode("Content-Encoding: nonce\0");
  const nonce = (await hmacSha256(prk, concatBytes(nonceInfo, new Uint8Array([0x01])))).subarray(0, 12);

  // RFC 8188 final record delimiter (0x02) with no extra zero padding.
  const paddedPlaintext = concatBytes(plaintext, new Uint8Array([0x02]));
  const aesKey = await crypto.subtle.importKey("raw", copyBytes(cek), { name: "AES-GCM" }, false, ["encrypt"]);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: copyBytes(nonce) }, aesKey, paddedPlaintext)
  );

  // RFC 8188 header: salt (16) || rs (4, big-endian) || idlen (1) || keyid (65)
  const recordSizeHeader = new Uint8Array(5);
  new DataView(recordSizeHeader.buffer).setUint32(0, RECORD_SIZE, false);
  recordSizeHeader[4] = asPublicBytes.byteLength;
  return concatBytes(salt, recordSizeHeader, asPublicBytes, ciphertext);
}

export async function sendWebPushNotification(
  subscription: PushSubscriptionData,
  payload: PushNotificationPayload,
  vapid: VapidConfig,
  fetchImpl: typeof fetch = fetch
): Promise<{ ok: boolean; status: number; gone: boolean }> {
  if (!isValidPushEndpoint(subscription.endpoint)) {
    return { ok: false, status: 400, gone: true };
  }
  const plaintext = TEXT_ENCODER.encode(JSON.stringify(payload));
  const body = await encryptWebPushPayload(plaintext, subscription.p256dh, subscription.auth);
  const authorization = await buildVapidAuthHeader({
    endpoint: subscription.endpoint,
    publicKey: vapid.publicKey,
    privateKey: vapid.privateKey,
    subject: vapid.subject
  });
  const response = await fetchImpl(subscription.endpoint, {
    method: "POST",
    headers: {
      Authorization: authorization,
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      TTL: String(DEFAULT_TTL_SECONDS),
      Urgency: "high"
    },
    body
  });
  return {
    ok: response.ok,
    status: response.status,
    gone: response.status === 404 || response.status === 410
  };
}

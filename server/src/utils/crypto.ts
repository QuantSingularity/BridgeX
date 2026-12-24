/**
 * Cryptographic helpers.
 *
 * Reversible secrets (institution tokens, webhook signing secrets) use
 * AES-256-GCM, which detects tampering. API client secrets are never
 * recovered, so only their SHA-256 digest is stored. They are 192-bit random
 * values, which is why a slow password hash is unnecessary.
 */
import crypto from "crypto";
import { config } from "../config";

const ALGORITHM = "aes-256-gcm";
const VERSION = "v2";
const IV_BYTES = 12;
const TAG_BYTES = 16;

const KEY = crypto
  .createHash("sha256")
  .update(config.encryption.key, "utf8")
  .digest();

/** Returns `v2:<iv>:<tag>:<ciphertext>`, all hex encoded. */
export function encrypt(plaintext: string): string {
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(ALGORITHM, KEY, iv, {
    authTagLength: TAG_BYTES,
  });
  const data = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  return [VERSION, iv, cipher.getAuthTag(), data]
    .map((part) => part.toString("hex"))
    .join(":");
}

export function decrypt(payload: string): string {
  const [version, iv, tag, data, ...rest] = payload.split(":");
  if (version !== VERSION || !iv || !tag || !data || rest.length > 0) {
    throw new Error("Invalid ciphertext format");
  }
  const decipher = crypto.createDecipheriv(
    ALGORITHM,
    KEY,
    Buffer.from(iv, "hex"),
    { authTagLength: TAG_BYTES },
  );
  decipher.setAuthTag(Buffer.from(tag, "hex"));
  return Buffer.concat([
    decipher.update(Buffer.from(data, "hex")),
    decipher.final(),
  ]).toString("utf8");
}

export function generateSecret(bytes = 32): string {
  return crypto.randomBytes(bytes).toString("hex");
}

export function hashSecret(secret: string): string {
  return crypto.createHash("sha256").update(secret, "utf8").digest("hex");
}

/** Constant-time comparison. Only the length of the inputs can be inferred. */
export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

export function hmacSign(secret: string, payload: string): string {
  return crypto.createHmac("sha256", secret).update(payload).digest("hex");
}

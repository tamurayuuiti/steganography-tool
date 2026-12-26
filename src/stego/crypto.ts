/**
 * パスワードと salt から、暗号化の鍵と書き込み位置の鍵を作る。
 *
 * パスワードがない場合も同じ手順で暗号化する。この場合は誰でも復号できるが、
 * 破損を検出でき、書き込む内容の偏りもなくなる。
 */

import type { Bytes } from "./payload";
import type { ScatterSeed } from "./scatter";

export const SALT_BYTES = 16;
/** AES-GCM が付ける認証タグの長さ */
export const TAG_BYTES = 16;

const PBKDF2_ITERATIONS = 600_000;
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const SEED_BYTES = 16;
const HKDF_INFO = "steganography-tool/v3";

export interface StegoKeys {
  key: CryptoKey;
  headerNonce: Bytes;
  bodyNonce: Bytes;
  seed: ScatterSeed;
}

async function stretchPassword(password: string, salt: Bytes): Promise<Bytes> {
  // 同じ見た目の文字が、入力環境によって別の文字コードになるのを防ぐ
  const passwordBytes = new TextEncoder().encode(password.normalize("NFKC"));
  const key = await crypto.subtle.importKey(
    "raw",
    passwordBytes,
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  return new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt, iterations: PBKDF2_ITERATIONS },
      key,
      KEY_BYTES * 8,
    ),
  );
}

export async function deriveKeys(
  password: string,
  salt: Bytes,
): Promise<StegoKeys> {
  const secret = password
    ? await stretchPassword(password, salt)
    : new Uint8Array(KEY_BYTES);

  const hkdfKey = await crypto.subtle.importKey("raw", secret, "HKDF", false, [
    "deriveBits",
  ]);
  const total = KEY_BYTES + NONCE_BYTES * 2 + SEED_BYTES;
  const material = new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt,
        info: new TextEncoder().encode(HKDF_INFO),
      },
      hkdfKey,
      total * 8,
    ),
  );

  let offset = 0;
  const take = (length: number) =>
    material.slice(offset, (offset += length));

  const key = await crypto.subtle.importKey(
    "raw",
    take(KEY_BYTES),
    "AES-GCM",
    false,
    ["encrypt", "decrypt"],
  );
  const headerNonce = take(NONCE_BYTES);
  const bodyNonce = take(NONCE_BYTES);
  const seedView = new DataView(take(SEED_BYTES).buffer);
  const seed = Uint32Array.from({ length: SEED_BYTES / 4 }, (_, i) =>
    seedView.getUint32(i * 4),
  );
  return { key, headerNonce, bodyNonce, seed };
}

/** salt は埋め込むたびに作り直すので、鍵と nonce の組が使い回されることはない */
export async function encrypt(
  key: CryptoKey,
  iv: Bytes,
  data: Bytes,
): Promise<Bytes> {
  return new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, data),
  );
}

/** 鍵が違うか、データが壊れていれば null を返す */
export async function decrypt(
  key: CryptoKey,
  iv: Bytes,
  data: Bytes,
): Promise<Bytes | null> {
  try {
    return new Uint8Array(
      await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, data),
    );
  } catch {
    return null;
  }
}

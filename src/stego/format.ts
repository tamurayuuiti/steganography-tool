/**
 * 現行の埋め込み形式。
 *
 *   [Salt (16)] [Header (5) + Tag (16)] [Body + Tag (16)]
 *
 * - Salt: 乱数。使えるチャンネルの先頭から順に書く
 * - Header: [Flags (uint8)] [BodyLen (uint32)] を AES-GCM で暗号化したもの
 * - Body: payload.ts の内容を AES-GCM で暗号化したもの
 *
 * Header と Body は、鍵から決まる順番で残りのチャンネル全体に散らして書く。
 * 画像に目印は残さず、Header を復号できたかどうかで埋め込みの有無を判断する。
 */

import {
  decrypt,
  deriveKeys,
  encrypt,
  SALT_BYTES,
  TAG_BYTES,
} from "./crypto";
import type { Bytes, PackedPayload } from "./payload";
import {
  type ChannelMap,
  createChannelMap,
  createPermutation,
  type ScatterSeed,
} from "./scatter";

/** 進捗を 0-1 の範囲で通知するコールバック */
export type RatioCallback = (ratio: number) => void;

const HEADER_BYTES = 1 + 4;
const SEALED_HEADER_BYTES = HEADER_BYTES + TAG_BYTES;
const SALT_BITS = SALT_BYTES * 8;
const FLAG_COMPRESSED = 1;
const OVERHEAD_BYTES = SALT_BYTES + SEALED_HEADER_BYTES + TAG_BYTES;
/** まとめて処理する大きさ（バイト数） */
const BLOCK_BYTES = 1024;
/** 進捗を通知する間隔（バイト数）。BLOCK_BYTES の倍数にする */
const PROGRESS_INTERVAL = 1 << 16;

/** 指定した画素数に埋め込める内容（PackedPayload）の最大バイト数 */
export function calcCapacity(opaquePixels: number): number {
  return Math.max(0, Math.floor((opaquePixels * 3) / 8) - OVERHEAD_BYTES);
}

/** startBit 以降のビットを書く位置（ピクセル配列のインデックス）で indices を埋める */
type BitLocator = (startBit: number, indices: Uint32Array) => void;

function createSaltLocator(channels: ChannelMap): BitLocator {
  return (startBit, indices) => {
    for (let i = 0; i < indices.length; i++) {
      indices[i] = channels.toIndex(startBit + i);
    }
  };
}

function createScatteredLocator(
  channels: ChannelMap,
  seed: ScatterSeed,
): BitLocator {
  const permute = createPermutation(channels.count - SALT_BITS, seed);
  return (startBit, indices) => {
    for (let i = 0; i < indices.length; i++) {
      indices[i] = channels.toIndex(SALT_BITS + permute(startBit + i));
    }
  };
}

/**
 * bytes を区切りごとに処理する。
 * 位置を先にまとめて求めると、1ビットずつ求めて読み書きするより速い。
 */
function forEachBlock(
  length: number,
  locate: BitLocator,
  startByte: number,
  onProgress: RatioCallback | undefined,
  process: (indices: Uint32Array, blockStart: number) => void,
): void {
  const buffer = new Uint32Array(BLOCK_BYTES * 8);
  for (let start = 0; start < length; start += BLOCK_BYTES) {
    const end = Math.min(start + BLOCK_BYTES, length);
    const indices = buffer.subarray(0, (end - start) * 8);
    locate((startByte + start) * 8, indices);
    process(indices, start);
    if (start % PROGRESS_INTERVAL === 0) onProgress?.(start / length);
  }
}

/**
 * 最下位ビットが目的の値になるよう、必要な画素だけ ±1 する。
 * ビットを上書きする方法と違い、偶数と奇数の値の数が揃う偏りが出ない。
 */
function writeBytes(
  pixels: Uint8ClampedArray,
  locate: BitLocator,
  bytes: Bytes,
  startByte = 0,
  onProgress?: RatioCallback,
): void {
  let random = crypto.getRandomValues(new Uint32Array(1))[0] | 1;
  forEachBlock(
    bytes.length,
    locate,
    startByte,
    onProgress,
    (indices, blockStart) => {
      for (let i = 0; i < indices.length; i++) {
        const bit = (bytes[blockStart + (i >> 3)] >> (7 - (i & 7))) & 1;
        const index = indices[i];
        const value = pixels[index];
        if ((value & 1) === bit) continue;

        // xorshift32
        random ^= random << 13;
        random ^= random >>> 17;
        random ^= random << 5;
        const isUp = value === 0 || (value !== 255 && random > 0);
        pixels[index] = isUp ? value + 1 : value - 1;
      }
    },
  );
}

function readBytes(
  pixels: Uint8ClampedArray,
  locate: BitLocator,
  length: number,
  startByte = 0,
  onProgress?: RatioCallback,
): Bytes {
  const bytes = new Uint8Array(length);
  forEachBlock(
    length,
    locate,
    startByte,
    onProgress,
    (indices, blockStart) => {
      for (let i = 0; i < indices.length; i++) {
        bytes[blockStart + (i >> 3)] |=
          (pixels[indices[i]] & 1) << (7 - (i & 7));
      }
    },
  );
  return bytes;
}

/** pixels を直接書き換えて埋め込む。password が空文字なら、誰でも取り出せる。 */
export async function embed(
  pixels: Uint8ClampedArray,
  payload: PackedPayload,
  password: string,
  onProgress?: RatioCallback,
): Promise<void> {
  const channels = createChannelMap(pixels);
  if (payload.bytes.length > calcCapacity(channels.count / 3)) {
    throw new Error("容量不足です");
  }

  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const keys = await deriveKeys(password, salt);

  const body = await encrypt(keys.key, keys.bodyNonce, payload.bytes);
  const header = new Uint8Array(HEADER_BYTES);
  const headerView = new DataView(header.buffer);
  headerView.setUint8(0, payload.compressed ? FLAG_COMPRESSED : 0);
  headerView.setUint32(1, body.length);
  const sealedHeader = await encrypt(keys.key, keys.headerNonce, header);

  const locate = createScatteredLocator(channels, keys.seed);
  writeBytes(pixels, createSaltLocator(channels), salt);
  writeBytes(pixels, locate, sealedHeader);
  writeBytes(pixels, locate, body, SEALED_HEADER_BYTES, onProgress);
}

/**
 * 埋め込まれた内容を取り出す。
 * 埋め込みがないか、パスワードが違えば null を返す。両者は区別できない。
 */
export async function extract(
  pixels: Uint8ClampedArray,
  password: string,
  onProgress?: RatioCallback,
): Promise<PackedPayload | null> {
  const channels = createChannelMap(pixels);
  if (channels.count < OVERHEAD_BYTES * 8) return null;

  const salt = readBytes(pixels, createSaltLocator(channels), SALT_BYTES);
  const keys = await deriveKeys(password, salt);
  const locate = createScatteredLocator(channels, keys.seed);

  const header = await decrypt(
    keys.key,
    keys.headerNonce,
    readBytes(pixels, locate, SEALED_HEADER_BYTES),
  );
  if (!header) return null;

  const headerView = new DataView(header.buffer);
  const bodyLength = headerView.getUint32(1);
  // 細工された画像で範囲外を読みに行かないようにする
  if (bodyLength > calcCapacity(channels.count / 3) + TAG_BYTES) return null;

  const body = readBytes(
    pixels,
    locate,
    bodyLength,
    SEALED_HEADER_BYTES,
    onProgress,
  );
  const bytes = await decrypt(keys.key, keys.bodyNonce, body);
  if (!bytes) {
    throw new Error(
      "埋め込まれたデータは見つかりましたが、壊れているため取り出せません。",
    );
  }
  return { bytes, compressed: headerView.getUint8(0) === FLAG_COMPRESSED };
}

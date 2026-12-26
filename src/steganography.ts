/**
 * LSBステガノグラフィー処理
 *
 * 画像のピクセルデータ（RGBA）の最下位ビットにファイルデータを埋め込む。
 *
 * --- データフォーマット仕様 ---
 * 現行形式: [Magic "STG2"] [NameLen (uint16)] [Name (UTF-8)] [DataLen (uint32)] [Data]
 *   完全に不透明な画素のRGBだけを使う。
 * 旧形式:   [NameLen (uint16)] [Name (UTF-8)] [DataLen (uint32)] [Data]
 *   透明度に関係なくすべての画素のRGBを使う。読み出しにのみ対応する。
 *
 * 拡張子は File.name に含まれるため、専用フィールドは持たない。
 */

import type { ExtractedFile, PreviewKind, ProgressCallback } from "./types";
import {
  BitReader,
  BitWriter,
  countOpaquePixels,
  decodeUtf8,
  STEGO_FORMAT,
} from "./utils/bitIO";

export const CONFIG = {
  /** UIフリーズを防ぐための処理単位（バイト数） */
  chunkSize: 50000,
  validImageTypes: ["image/png", "image/jpeg", "image/heif"],
  validImageExts: ["png", "jpg", "jpeg", "heif"],
} as const;

/** 現行形式の目印（"STG2"）。旧形式ではファイル名長にあたる位置で、重なることはない。 */
const MAGIC = new Uint8Array([0x53, 0x54, 0x47, 0x32]);

/** ヘッダーのうち、目印を除いた部分（ファイル名長＋ファイル名＋データ長）のビット数 */
function calcLegacyHeaderBits(nameByteLength: number): number {
  return (
    STEGO_FORMAT.uint16Bits +
    nameByteLength * STEGO_FORMAT.bitsPerByte +
    STEGO_FORMAT.uint32Bits
  );
}

/** 指定した画素数に埋め込めるデータの最大バイト数。ヘッダーも入らない場合は負になる。 */
export function calcMaxDataBytes(
  opaquePixels: number,
  nameByteLength: number,
): number {
  const embeddableBits = opaquePixels * STEGO_FORMAT.embeddableChannelsPerPixel;
  const headerBits =
    MAGIC.length * STEGO_FORMAT.bitsPerByte +
    calcLegacyHeaderBits(nameByteLength);
  return Math.floor((embeddableBits - headerBits) / STEGO_FORMAT.bitsPerByte);
}

/** メインスレッドを解放して描画更新させる */
function yieldToUi(): Promise<unknown> {
  return new Promise((resolve) => requestAnimationFrame(resolve));
}

/** 0〜total を分割して処理し、区切りごとに進捗（0-1）を通知する */
async function processInChunks(
  total: number,
  processByte: (index: number) => void,
  onRatio: (ratio: number) => void,
): Promise<void> {
  let processed = 0;
  while (processed < total) {
    const chunkEnd = Math.min(processed + CONFIG.chunkSize, total);
    for (let i = processed; i < chunkEnd; i++) processByte(i);
    processed = chunkEnd;
    onRatio(processed / total);
    await yieldToUi();
  }
}

/**
 * ビット埋め込み処理（分割実行版）。
 * pixelData を直接書き換える（Uint8ClampedArray を破壊的に更新）。
 */
export async function embed(
  pixelData: Uint8ClampedArray,
  nameBytes: Uint8Array,
  fileBytes: Uint8Array,
  onProgress: ProgressCallback,
): Promise<void> {
  const writer = new BitWriter(pixelData, "opaque");

  writer.writeBytes(MAGIC);
  writer.writeUint16(nameBytes.length);
  writer.writeBytes(nameBytes);
  writer.writeUint32(fileBytes.length);

  // プログレスバー: 0-90%
  await processInChunks(
    fileBytes.length,
    (i) => writer.writeByte(fileBytes[i]),
    (ratio) => onProgress(ratio * 90),
  );
}

interface Payload {
  fileName: string;
  dataLength: number;
  /** データ本体の先頭まで読み進めた Reader */
  reader: BitReader;
}

/** ファイル名とデータ長を読む。埋め込みデータとしてあり得ない内容なら null を返す。 */
function readNameAndLength(
  reader: BitReader,
  capacityBits: number,
): Payload | null {
  if (capacityBits < calcLegacyHeaderBits(0)) return null;

  const nameLength = reader.readUint16();
  const remainingBits = capacityBits - calcLegacyHeaderBits(nameLength);
  if (nameLength === 0 || remainingBits < 0) return null;

  let fileName: string;
  try {
    fileName = decodeUtf8(reader.readBytes(nameLength));
  } catch {
    return null;
  }
  if (fileName.includes("\0")) return null;

  const dataLength = reader.readUint32();
  if (dataLength * STEGO_FORMAT.bitsPerByte > remainingBits) return null;

  return { fileName, dataLength, reader };
}

/** 現行形式の埋め込みデータを探す */
function findCurrentPayload(pixelData: Uint8ClampedArray): Payload | null {
  const capacityBits =
    countOpaquePixels(pixelData) * STEGO_FORMAT.embeddableChannelsPerPixel;
  const magicBits = MAGIC.length * STEGO_FORMAT.bitsPerByte;
  if (capacityBits < magicBits) return null;

  const reader = new BitReader(pixelData, "opaque");
  if (!MAGIC.every((byte) => reader.readByte() === byte)) return null;
  return readNameAndLength(reader, capacityBits - magicBits);
}

/** 旧形式の埋め込みデータを探す。目印がないため、内容の妥当性だけで判断する。 */
function findLegacyPayload(pixelData: Uint8ClampedArray): Payload | null {
  const pixels = pixelData.length / STEGO_FORMAT.channelsPerPixel;
  return readNameAndLength(
    new BitReader(pixelData, "all"),
    pixels * STEGO_FORMAT.embeddableChannelsPerPixel,
  );
}

/**
 * 検証処理（分割実行版）。
 * 保存する画像から読み直したピクセルデータを渡し、元データと一致しなければ例外を投げる。
 */
export async function verify(
  pixelData: Uint8ClampedArray,
  originalName: string,
  originalFileBytes: Uint8Array,
  onProgress: ProgressCallback,
): Promise<void> {
  const mismatch = () =>
    new Error(
      "検証エラー: 保存用の画像からデータを正しく読み出せませんでした。",
    );

  const payload = findCurrentPayload(pixelData);
  if (
    !payload ||
    payload.fileName !== originalName ||
    payload.dataLength !== originalFileBytes.length
  ) {
    throw mismatch();
  }

  // プログレスバー: 90-100%
  await processInChunks(
    payload.dataLength,
    (i) => {
      if (payload.reader.readByte() !== originalFileBytes[i]) throw mismatch();
    },
    (ratio) => onProgress(90 + ratio * 10),
  );
}

/**
 * バイト数を読みやすい単位（Bytes/KB/MB/GB）の文字列に変換する。
 */
export function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 Bytes";
  const k = 1024;
  const sizes = ["Bytes", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${sizes[i]}`;
}

/**
 * ファイルが対応している画像形式かどうかを判定する。
 */
export function isValidImage(file: File): boolean {
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  return (
    CONFIG.validImageTypes.includes(
      file.type as (typeof CONFIG.validImageTypes)[number],
    ) ||
    CONFIG.validImageExts.includes(
      ext as (typeof CONFIG.validImageExts)[number],
    )
  );
}

/**
 * フルファイル名（例: "photo.png"）から拡張子を取り出す。
 * ドットが先頭以外に無い場合は拡張子なしとして扱う（隠しファイル等の先頭ドットは無視）。
 */
function getExtension(fileName: string): string {
  const lastDotIndex = fileName.lastIndexOf(".");
  return lastDotIndex <= 0 ? "" : fileName.slice(lastDotIndex + 1);
}

/**
 * 抽出処理（分割実行版）。
 * 現行形式、旧形式の順に探し、どちらも見つからなければ例外を投げる。
 */
export async function extract(
  pixelData: Uint8ClampedArray,
  onProgress: ProgressCallback,
): Promise<ExtractedFile> {
  const payload = findCurrentPayload(pixelData) ?? findLegacyPayload(pixelData);
  if (!payload) {
    throw new Error(
      "このツールで埋め込まれたデータが見つかりませんでした。埋め込み後に変換や圧縮をした画像からは取り出せません。",
    );
  }

  const data = new Uint8Array(payload.dataLength);
  await processInChunks(
    data.length,
    (i) => {
      data[i] = payload.reader.readByte();
    },
    (ratio) => onProgress(Math.round(ratio * 100)),
  );

  return {
    name: payload.fileName,
    extension: getExtension(payload.fileName),
    blob: new Blob([data]),
  };
}

/**
 * 容量をBytes/KB/MBに変換する（抽出ツール仕様: GB単位は表示しない）。
 */
export function formatExtractedSize(size: number): string {
  if (size >= 1048576) {
    return `${(size / 1048576).toFixed(2)} MB`;
  } else if (size >= 1024) {
    return `${(size / 1024).toFixed(2)} KB`;
  }
  return `${size} バイト`;
}

/**
 * 拡張子からプレビュー種別を判定する。
 */
export function getPreviewKind(extension: string): PreviewKind {
  const ext = extension.toLowerCase();
  if (ext === "png" || ext === "jpg" || ext === "jpeg") return "image";
  if (ext === "wav") return "audio";
  if (ext === "txt" || ext === "json" || ext === "csv") return "text";
  return "unsupported";
}

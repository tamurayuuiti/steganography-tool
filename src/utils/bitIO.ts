/**
 * LSBステガノグラフィー用のビット単位読み書きユーティリティ。
 *
 * ピクセルデータ（RGBA Uint8ClampedArray）に対して、Alphaチャンネルを
 * スキップしながら最下位ビット（LSB）を読み書きする処理は
 * 埋め込み・検証・抽出のすべてで共通のため、ここに集約する。
 */

/**
 * ステガノグラフィーのヘッダー仕様・チャンネル構成を一元管理する定数。
 * フォーマットに関わる値はすべてここを参照し、各処理関数での再定義・マジックナンバー化を避ける。
 */
export const STEGO_FORMAT = {
  /** ファイル名長フィールドのビット数（uint16） */
  uint16Bits: 16,
  /** データ長フィールドのビット数（uint32） */
  uint32Bits: 32,
  /** 1バイトのビット数 */
  bitsPerByte: 8,
  /** 1ピクセルあたりのチャンネル数（RGBA） */
  channelsPerPixel: 4,
  /** 1ピクセルあたり埋め込みに使用できるチャンネル数（RGB。Alphaは透明度保持のため除外） */
  embeddableChannelsPerPixel: 3,
} as const;

/**
 * 読み書きの対象にする画素。
 * - "opaque": 完全に不透明な画素だけを使う（現行形式）。
 *   Canvas は半透明の画素のRGB値を丸めて保存するため、そこに書いたビットはPNG化で壊れる。
 * - "all": 透明度に関係なくすべての画素を使う（旧形式の読み出し用）。
 */
export type PixelScope = "opaque" | "all";

const ALPHA_OFFSET = STEGO_FORMAT.channelsPerPixel - 1;
const OPAQUE = 255;

/**
 * index 以降で、ビットを読み書きできる最初のチャンネルの位置を返す。
 * Alphaチャンネル（インデックス3, 7, 11...）と、対象外の画素を読み飛ばす。
 */
function findChannel(
  pixelData: Uint8ClampedArray,
  index: number,
  scope: PixelScope,
): number {
  let i = index;
  if (i % STEGO_FORMAT.channelsPerPixel === ALPHA_OFFSET) i++;
  if (scope === "opaque" && i % STEGO_FORMAT.channelsPerPixel === 0) {
    while (i < pixelData.length && pixelData[i + ALPHA_OFFSET] !== OPAQUE) {
      i += STEGO_FORMAT.channelsPerPixel;
    }
  }
  if (i >= pixelData.length) {
    throw new RangeError("画像の範囲を超えて読み書きしようとしました");
  }
  return i;
}

/** 完全に不透明な画素の数を数える */
export function countOpaquePixels(pixelData: Uint8ClampedArray): number {
  let count = 0;
  for (
    let i = ALPHA_OFFSET;
    i < pixelData.length;
    i += STEGO_FORMAT.channelsPerPixel
  ) {
    if (pixelData[i] === OPAQUE) count++;
  }
  return count;
}

/**
 * ピクセルデータへのLSBビット書き込みを行うWriter。
 * 内部でAlphaチャンネルと対象外の画素を自動スキップしながら、現在位置を進める。
 */
export class BitWriter {
  private pixelIndex = 0;
  private readonly pixelData: Uint8ClampedArray;
  private readonly scope: PixelScope;

  constructor(pixelData: Uint8ClampedArray, scope: PixelScope) {
    this.pixelData = pixelData;
    this.scope = scope;
  }

  /** 数値を指定ビット数（MSB→LSB順）で書き込む */
  writeBits(value: number, bitCount: number): void {
    for (let i = bitCount - 1; i >= 0; i--) {
      const bit = (value >> i) & 1;
      this.pixelIndex = findChannel(
        this.pixelData,
        this.pixelIndex,
        this.scope,
      );
      this.pixelData[this.pixelIndex] =
        (this.pixelData[this.pixelIndex] & 0xfe) | bit;
      this.pixelIndex++;
    }
  }

  /** uint16値を書き込む（ヘッダーの長さフィールド用） */
  writeUint16(value: number): void {
    this.writeBits(value, STEGO_FORMAT.uint16Bits);
  }

  /** uint32値を書き込む（ヘッダーの長さフィールド用） */
  writeUint32(value: number): void {
    this.writeBits(value, STEGO_FORMAT.uint32Bits);
  }

  /** バイト配列を順に書き込む（1バイト = 8ビット） */
  writeBytes(bytes: Uint8Array): void {
    for (let i = 0; i < bytes.length; i++) {
      this.writeBits(bytes[i], STEGO_FORMAT.bitsPerByte);
    }
  }

  /** 1バイトのみ書き込む */
  writeByte(byte: number): void {
    this.writeBits(byte, STEGO_FORMAT.bitsPerByte);
  }
}

/**
 * ピクセルデータからのLSBビット読み出しを行うReader。
 * 内部でAlphaチャンネルと対象外の画素を自動スキップしながら、現在位置を進める。
 */
export class BitReader {
  private pixelIndex = 0;
  private readonly pixelData: Uint8ClampedArray;
  private readonly scope: PixelScope;

  constructor(pixelData: Uint8ClampedArray, scope: PixelScope) {
    this.pixelData = pixelData;
    this.scope = scope;
  }

  /** 指定ビット数（MSB→LSB順）を読み出して数値として復元する */
  readBits(bitCount: number): number {
    let value = 0;
    for (let i = 0; i < bitCount; i++) {
      this.pixelIndex = findChannel(
        this.pixelData,
        this.pixelIndex,
        this.scope,
      );
      const bit = this.pixelData[this.pixelIndex] & 1;
      value = (value << 1) | bit;
      this.pixelIndex++;
    }
    return value;
  }

  /** uint16値を読み出す（ヘッダーの長さフィールド用） */
  readUint16(): number {
    return this.readBits(STEGO_FORMAT.uint16Bits);
  }

  /** uint32値を読み出す（ヘッダーの長さフィールド用） */
  readUint32(): number {
    // ビット演算の結果は符号付き32ビットになるため、符号なしに直す
    return this.readBits(STEGO_FORMAT.uint32Bits) >>> 0;
  }

  /** 1バイト読み出す */
  readByte(): number {
    return this.readBits(STEGO_FORMAT.bitsPerByte);
  }

  /** 指定バイト数を読み出してUint8Arrayとして返す */
  readBytes(length: number): Uint8Array {
    const bytes = new Uint8Array(length);
    for (let i = 0; i < length; i++) {
      bytes[i] = this.readByte();
    }
    return bytes;
  }
}

/** UTF-8文字列をバイト配列にエンコードする（ファイル名のシリアライズに使用） */
export function encodeUtf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/**
 * バイト配列をUTF-8文字列にデコードする（ファイル名のデシリアライズに使用）。
 * UTF-8として正しくない場合は例外を投げる。
 */
export function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

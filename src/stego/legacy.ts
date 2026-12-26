/**
 * 以前の形式の読み出し。新しく書き込むことはない。
 *
 * - 2番目の形式: [Magic "STG2"] [NameLen (uint16)] [Name (UTF-8)] [DataLen (uint32)] [Data]
 *   完全に不透明な画素のRGBに、先頭から順に書かれている。
 * - 最初の形式:  [NameLen (uint16)] [Name (UTF-8)] [DataLen (uint32)] [Data]
 *   透明度に関係なくすべての画素のRGBに、先頭から順に書かれている。
 */

import type { HiddenFile } from "./payload";
import { type ChannelMap, createChannelMap } from "./scatter";

const MAGIC = [0x53, 0x54, 0x47, 0x32]; // "STG2"
const NAME_LENGTH_BYTES = 2;
const DATA_LENGTH_BYTES = 4;

/** 最下位ビットを先頭から順に読む */
class SequentialReader {
  private position = 0;
  private readonly pixels: Uint8ClampedArray;
  private readonly channels: ChannelMap;

  constructor(pixels: Uint8ClampedArray, channels: ChannelMap) {
    this.pixels = pixels;
    this.channels = channels;
  }

  get remainingBytes(): number {
    return Math.floor((this.channels.count - this.position) / 8);
  }

  readBytes(length: number): Uint8Array<ArrayBuffer> {
    const bytes = new Uint8Array(length);
    for (let i = 0; i < length; i++) {
      let byte = 0;
      for (let b = 0; b < 8; b++) {
        const index = this.channels.toIndex(this.position++);
        byte = (byte << 1) | (this.pixels[index] & 1);
      }
      bytes[i] = byte;
    }
    return bytes;
  }

  /** 符号なし整数（ビッグエンディアン）を読む */
  readUint(length: number): number {
    return this.readBytes(length).reduce((acc, byte) => acc * 256 + byte, 0);
  }
}

/** 埋め込みデータとしてあり得ない内容なら null を返す */
function readFile(reader: SequentialReader): HiddenFile | null {
  if (reader.remainingBytes < NAME_LENGTH_BYTES) return null;
  const nameLength = reader.readUint(NAME_LENGTH_BYTES);
  if (
    nameLength === 0 ||
    nameLength + DATA_LENGTH_BYTES > reader.remainingBytes
  ) {
    return null;
  }

  let name: string;
  try {
    name = new TextDecoder("utf-8", { fatal: true }).decode(
      reader.readBytes(nameLength),
    );
  } catch {
    return null;
  }
  if (name.includes("\0")) return null;

  const dataLength = reader.readUint(DATA_LENGTH_BYTES);
  if (dataLength > reader.remainingBytes) return null;
  return { name, data: reader.readBytes(dataLength) };
}

function readSecondFormat(pixels: Uint8ClampedArray): HiddenFile | null {
  const reader = new SequentialReader(pixels, createChannelMap(pixels));
  if (reader.remainingBytes < MAGIC.length) return null;
  const magic = reader.readBytes(MAGIC.length);
  return MAGIC.every((byte, i) => magic[i] === byte) ? readFile(reader) : null;
}

function readFirstFormat(pixels: Uint8ClampedArray): HiddenFile | null {
  const allPixels: ChannelMap = {
    count: (pixels.length / 4) * 3,
    toIndex: (channel) => channel + Math.floor(channel / 3),
  };
  return readFile(new SequentialReader(pixels, allPixels));
}

export function extractLegacy(pixels: Uint8ClampedArray): HiddenFile | null {
  return readSecondFormat(pixels) ?? readFirstFormat(pixels);
}

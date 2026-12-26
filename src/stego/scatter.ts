/**
 * 埋め込みに使うチャンネルの並びと、書き込み位置の分散。
 *
 * 完全に不透明な画素のRGBだけを使う。Canvas は半透明の画素のRGB値を丸めて保存するため、
 * そこに書いたビットはPNG化で壊れる。
 */

const CHANNELS_PER_PIXEL = 4;
const COLORS_PER_PIXEL = 3;
const ALPHA_OFFSET = 3;
const OPAQUE = 255;

/** 位置の並べ替えに使う鍵（32ビット整数4つ） */
export type ScatterSeed = Uint32Array;

/** 完全に不透明な画素の数を数える */
export function countOpaquePixels(pixels: Uint8ClampedArray): number {
  let count = 0;
  for (let i = ALPHA_OFFSET; i < pixels.length; i += CHANNELS_PER_PIXEL) {
    if (pixels[i] === OPAQUE) count++;
  }
  return count;
}

/*
 * 以下の (x / 3) | 0 は Math.floor(x / 3) と同じ。1ビットごとに呼ぶ処理なので、
 * 32ビット整数のまま計算できる書き方にしている。
 */

/** 埋め込みに使えるチャンネルを0からの通し番号で扱う */
export interface ChannelMap {
  /** 使えるチャンネルの総数 */
  count: number;
  /** 通し番号をピクセル配列のインデックスに変換する */
  toIndex: (channel: number) => number;
}

export function createChannelMap(pixels: Uint8ClampedArray): ChannelMap {
  const opaquePixels = countOpaquePixels(pixels);
  const count = opaquePixels * COLORS_PER_PIXEL;

  // すべて不透明なら計算だけで求まるので、対応表を作らずメモリを節約する
  if (opaquePixels * CHANNELS_PER_PIXEL === pixels.length) {
    return {
      count,
      toIndex: (channel) => channel + ((channel / COLORS_PER_PIXEL) | 0),
    };
  }

  const offsets = new Uint32Array(opaquePixels);
  let n = 0;
  for (let i = 0; i < pixels.length; i += CHANNELS_PER_PIXEL) {
    if (pixels[i + ALPHA_OFFSET] === OPAQUE) offsets[n++] = i;
  }
  return {
    count,
    toIndex: (channel) =>
      offsets[((channel / COLORS_PER_PIXEL) | 0)] +
      (channel % COLORS_PER_PIXEL),
  };
}

function mix(value: number, key: number): number {
  let x = Math.imul(value ^ key, 0x9e3779b1);
  x = Math.imul(x ^ (x >>> 15), 0x85ebca6b);
  return x ^ (x >>> 13);
}

/**
 * 0〜size-1 を重複なく並べ替える関数を作る。
 *
 * 並べ替え表を持つと画素数に比例して大きなメモリを使うため、Feistel構造で1つずつ計算する。
 * size を超えた値は、範囲に収まるまで繰り返し変換する（平均2回未満）。
 */
export function createPermutation(
  size: number,
  seed: ScatterSeed,
): (index: number) => number {
  const bits = Math.max(2, 32 - Math.clz32(size - 1));
  const lowBits = bits >>> 1;
  const lowMask = 2 ** lowBits - 1;
  const highMask = 2 ** (bits - lowBits) - 1;
  const [k0, k1, k2, k3] = seed;

  return (index) => {
    let value = index;
    do {
      let low = value & lowMask;
      let high = value >>> lowBits;
      high ^= mix(low, k0) & highMask;
      low ^= mix(high, k1) & lowMask;
      high ^= mix(low, k2) & highMask;
      low ^= mix(high, k3) & lowMask;
      value = (high << lowBits) | low;
    } while (value >= size);
    return value;
  };
}

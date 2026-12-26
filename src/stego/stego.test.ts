import { describe, expect, it } from "vitest";
import { calcCapacity, embed, extract } from "./format";
import { packFile, unpackFile } from "./payload";
import { revealFile } from "./reveal";
import {
  countOpaquePixels,
  createChannelMap,
  createPermutation,
} from "./scatter";

type Pixels = Uint8ClampedArray<ArrayBuffer>;

/** 模様のある画像を作る。alphaAt で画素ごとの透明度を決める。 */
function createPixels(
  count: number,
  alphaAt: (pixel: number) => number,
): Pixels {
  const pixels = new Uint8ClampedArray(count * 4);
  for (let p = 0; p < count; p++) {
    pixels.set([(p * 7) % 256, (p * 3 + 90) % 256, p % 256, alphaAt(p)], p * 4);
  }
  return pixels;
}

const opaque = () => 255;
/** 先頭を含めて、透明・半透明・不透明が混ざった画像 */
const mixed = (pixel: number) => [0, 128, 255, 254, 255][pixel % 5];

/** 圧縮しても小さくならないデータ */
function createNoise(length: number) {
  const noise = new Uint8Array(length);
  // 一度に作れる乱数は65,536バイトまで
  for (let i = 0; i < length; i += 65_536) {
    crypto.getRandomValues(noise.subarray(i, i + 65_536));
  }
  return noise;
}

async function hide(
  pixels: Pixels,
  name: string,
  data: Uint8Array<ArrayBuffer>,
  password = "",
) {
  await embed(pixels, await packFile({ name, data }), password);
}

/** 以前の形式で書き込む。magic を渡すと2番目の形式、渡さなければ最初の形式になる。 */
function hideLegacy(
  pixels: Pixels,
  name: string,
  data: Uint8Array,
  { magic = "", dataLength = data.length } = {},
) {
  const encoder = new TextEncoder();
  const nameBytes = encoder.encode(name);
  const bytes = [
    ...encoder.encode(magic),
    nameBytes.length >> 8,
    nameBytes.length & 0xff,
    ...nameBytes,
    ...[24, 16, 8, 0].map((shift) => (dataLength >>> shift) & 0xff),
    ...data,
  ];
  const channels = magic
    ? createChannelMap(pixels)
    : { toIndex: (channel: number) => channel + Math.floor(channel / 3) };
  bytes.forEach((byte, i) => {
    for (let b = 0; b < 8; b++) {
      const index = channels.toIndex(i * 8 + b);
      pixels[index] = (pixels[index] & 0xfe) | ((byte >> (7 - b)) & 1);
    }
  });
}

describe("createPermutation", () => {
  it.each([2, 3, 100, 1024, 1025, 50_000])(
    "0〜%d-1 を重複なく並べ替える",
    (size) => {
      const permute = createPermutation(size, new Uint32Array([1, 2, 3, 4]));
      const values = Array.from({ length: size }, (_, i) => permute(i));
      expect(new Set(values).size).toBe(size);
      expect(Math.max(...values)).toBe(size - 1);
    },
  );

  it("先頭の一部だけでも、全体にまんべんなく散らばる", () => {
    const size = 300_000;
    const permute = createPermutation(size, createSeed());
    const buckets = new Array<number>(10).fill(0);
    for (let i = 0; i < 10_000; i++) {
      buckets[Math.floor((permute(i) / size) * 10)]++;
    }
    for (const count of buckets) {
      expect(count).toBeGreaterThan(850);
      expect(count).toBeLessThan(1150);
    }
  });
});

function createSeed() {
  return new Uint32Array([0x12345678, 0x9abcdef0, 0x0fedcba9, 0x87654321]);
}

describe("埋め込みと取り出し", () => {
  it.each([
    ["日本語の名前", "メモ.txt", 500],
    ["拡張子なし", "README", 3],
    ["0バイト", "empty.txt", 0],
    ["大きなファイル", "data.bin", 100_000],
  ])("%s のファイルを元どおり取り出せる", async (_, name, size) => {
    for (const password of ["", "合言葉"]) {
      const data = createNoise(size);
      const pixels = createPixels(300_000, opaque);
      await hide(pixels, name, data, password);
      expect(await revealFile(pixels, password)).toEqual({ name, data });
    }
  });

  it("縮むデータだけ圧縮する", async () => {
    const text = new TextEncoder().encode("こんにちは".repeat(100));
    const packedText = await packFile({ name: "a.txt", data: text });
    expect(packedText.compressed).toBe(true);
    expect(packedText.bytes.length).toBeLessThan(text.length / 5);
    expect((await unpackFile(packedText)).data).toEqual(text);

    const noise = await packFile({ name: "a.bin", data: createNoise(1000) });
    expect(noise.compressed).toBe(false);
  });

  it("透明・半透明の画素には触れず、そのRGB値が変わっても取り出せる", async () => {
    const data = createNoise(200);
    const pixels = createPixels(5000, mixed);
    const original = pixels.slice();
    await hide(pixels, "a.bin", data);

    for (let i = 0; i < pixels.length; i += 4) {
      expect(pixels[i + 3]).toBe(original[i + 3]);
      if (pixels[i + 3] === 255) continue;
      expect(pixels.slice(i, i + 3)).toEqual(original.slice(i, i + 3));
      pixels.fill(0, i, i + 3);
    }
    expect((await revealFile(pixels, "")).data).toEqual(data);
  });

  it("容量の上限まで埋め込んでも、色の値は1しか変わらない", async () => {
    const pixels = createPixels(1000, mixed);
    const original = pixels.slice();
    const capacity = calcCapacity(countOpaquePixels(pixels));

    const bytes = createNoise(capacity);
    await embed(pixels, { bytes, compressed: false }, "");
    expect((await extract(pixels, ""))?.bytes).toEqual(bytes);
    pixels.forEach((value, i) => {
      expect(Math.abs(value - original[i])).toBeLessThanOrEqual(1);
    });

    await expect(
      embed(
        pixels,
        { bytes: createNoise(capacity + 1), compressed: false },
        "",
      ),
    ).rejects.toThrow("容量不足");
  });

  it("データが壊れていれば、取り出さずにエラーにする", async () => {
    const pixels = createPixels(5000, opaque);
    await hide(pixels, "a.bin", createNoise(1700));
    // salt（先頭128チャンネル）より後ろのうち、ごく一部だけを変える
    const last = pixels.length - 2;
    let damaged = false;
    for (let i = last; i > 1000 && !damaged; i -= 4) {
      const copy = pixels.slice();
      copy[i] ^= 1;
      damaged = await revealFile(copy, "").then(
        () => false,
        (err: Error) => err.message.includes("壊れているため"),
      );
    }
    expect(damaged).toBe(true);
  });
});

describe("パスワード", () => {
  it("違うパスワードや空欄では取り出せない", async () => {
    const pixels = createPixels(5000, opaque);
    await hide(pixels, "a.bin", createNoise(100), "正しい");
    await expect(revealFile(pixels, "違う")).rejects.toThrow(
      "パスワードが違います",
    );
    await expect(revealFile(pixels, "")).rejects.toThrow(
      "パスワードを入力してください",
    );
  });

  it("全角と半角の違いは区別しない", async () => {
    const pixels = createPixels(5000, opaque);
    await hide(pixels, "a.bin", createNoise(100), "ｐａｓｓ１");
    expect((await revealFile(pixels, "pass1")).name).toBe("a.bin");
  });

  it("パスワードなしの画像は、入力していても取り出せる", async () => {
    const pixels = createPixels(5000, opaque);
    await hide(pixels, "a.bin", createNoise(100));
    expect((await revealFile(pixels, "余分")).name).toBe("a.bin");
  });
});

describe("以前の形式の画像", () => {
  const data = Uint8Array.from({ length: 300 }, (_, i) => i % 256);

  it.each([
    ["最初の形式", "", opaque],
    ["最初の形式で、途中に透明な画素がある", "", mixed],
    ["2番目の形式", "STG2", opaque],
    ["2番目の形式で、途中に透明な画素がある", "STG2", mixed],
  ])("%s から取り出せる", async (_, magic, alphaAt) => {
    const pixels = createPixels(5000, alphaAt);
    hideLegacy(pixels, "写真.png", data, { magic });
    expect(await revealFile(pixels, "")).toEqual({ name: "写真.png", data });
  });
});

describe("埋め込みデータがない画像", () => {
  it.each([
    ["黒", new Uint8ClampedArray(4000).fill(0)],
    ["白", new Uint8ClampedArray(4000).fill(255)],
    ["模様", createPixels(5000, opaque)],
    ["1画素", createPixels(1, opaque)],
    ["透明な1画素", createPixels(1, () => 0)],
  ])("%s の画像では見つからないと伝える", async (_, pixels) => {
    await expect(revealFile(pixels, "")).rejects.toThrow(
      "見つかりませんでした",
    );
  });

  it.each(["", "STG2"])(
    "以前の形式（%s）で、データ長が画像の容量を超えていれば見つからないと伝える",
    async (magic) => {
      for (const dataLength of [5000, 0xffffffff]) {
        const pixels = createPixels(5000, opaque);
        hideLegacy(pixels, "a.txt", new Uint8Array(), { magic, dataLength });
        await expect(revealFile(pixels, "")).rejects.toThrow(
          "見つかりませんでした",
        );
      }
    },
  );
});

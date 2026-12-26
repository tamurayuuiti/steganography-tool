import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  calcMaxDataBytes,
  CONFIG,
  embed,
  extract,
  verify,
} from "@/steganography";
import { BitWriter, countOpaquePixels, encodeUtf8 } from "@/utils/bitIO";

const noop = () => {};

beforeAll(() => {
  vi.stubGlobal("requestAnimationFrame", (callback: () => void) =>
    setTimeout(callback, 0),
  );
});

/** 模様のある画像を作る。alphaAt で画素ごとの透明度を決める。 */
function createPixels(count: number, alphaAt: (pixel: number) => number) {
  const data = new Uint8ClampedArray(count * 4);
  for (let p = 0; p < count; p++) {
    data.set([(p * 7) % 256, (p * 3 + 90) % 256, p % 256, alphaAt(p)], p * 4);
  }
  return data;
}

const opaque = () => 255;
/** 先頭を含めて、透明・半透明・不透明が混ざった画像 */
const mixed = (pixel: number) => [0, 128, 255, 254, 255][pixel % 5];

/** CanvasがPNG化するときと同様に、不透明でない画素のRGB値を壊す */
function damageTranslucentPixels(data: Uint8ClampedArray) {
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] !== 255) data.fill(0, i, i + 3);
  }
}

/** 目印のない旧形式で書き込む */
function embedLegacy(
  data: Uint8ClampedArray,
  name: string,
  file: Uint8Array,
  dataLength = file.length,
) {
  const writer = new BitWriter(data, "all");
  const nameBytes = encodeUtf8(name);
  writer.writeUint16(nameBytes.length);
  writer.writeBytes(nameBytes);
  writer.writeUint32(dataLength);
  writer.writeBytes(file);
}

async function extractBytes(data: Uint8ClampedArray) {
  const result = await extract(data, noop);
  return {
    name: result.name,
    extension: result.extension,
    bytes: new Uint8Array(await result.blob.arrayBuffer()),
  };
}

describe("埋め込みと抽出", () => {
  it.each([
    ["日本語の名前", "メモ.txt", 500],
    ["拡張子なし", "README", 3],
    ["0バイト", "empty.txt", 0],
    ["複数の区切りにまたがる大きさ", "data.bin", CONFIG.chunkSize * 2 + 1],
  ])("%s のファイルを元どおり取り出せる", async (_, name, size) => {
    const file = Uint8Array.from({ length: size }, (_, i) => (i * 31) % 256);
    const data = createPixels(300_000, opaque);

    await embed(data, encodeUtf8(name), file, noop);
    await verify(data, name, file, noop);

    const result = await extractBytes(data);
    expect(result.name).toBe(name);
    expect(result.bytes).toEqual(file);
  });

  it("透明・半透明の画素のRGB値が変わっても取り出せる", async () => {
    const file = Uint8Array.from({ length: 200 }, (_, i) => i);
    const data = createPixels(5000, mixed);

    await embed(data, encodeUtf8("a.bin"), file, noop);
    damageTranslucentPixels(data);

    await verify(data, "a.bin", file, noop);
    expect((await extractBytes(data)).bytes).toEqual(file);
  });

  it("容量の上限ちょうどまで埋め込める", async () => {
    const data = createPixels(1000, mixed);
    const max = calcMaxDataBytes(countOpaquePixels(data), 1);

    const file = new Uint8Array(max).fill(0xa5);
    await embed(data, encodeUtf8("a"), file, noop);
    expect((await extractBytes(data)).bytes).toEqual(file);

    await expect(
      embed(data, encodeUtf8("a"), new Uint8Array(max + 1), noop),
    ).rejects.toThrow(RangeError);
  });

  it("データが壊れていれば検証に失敗する", async () => {
    const file = new Uint8Array(100).fill(1);
    const data = createPixels(5000, opaque);
    await embed(data, encodeUtf8("a.bin"), file, noop);
    data[800] ^= 1;
    await expect(verify(data, "a.bin", file, noop)).rejects.toThrow(
      "検証エラー",
    );
  });
});

describe("旧形式の画像", () => {
  it.each([
    ["不透明", opaque],
    ["データより後ろだけ透明", (p: number) => (p < 2000 ? 255 : 0)],
    ["途中に透明な画素がある", mixed],
  ])("%s の画像から取り出せる", async (_, alphaAt) => {
    const file = Uint8Array.from({ length: 300 }, (_, i) => i % 256);
    const data = createPixels(5000, alphaAt);
    embedLegacy(data, "写真.png", file);

    expect(await extractBytes(data)).toEqual({
      name: "写真.png",
      extension: "png",
      bytes: file,
    });
  });
});

describe("埋め込みデータがない画像", () => {
  it.each([
    ["黒", new Uint8ClampedArray(4000).fill(0)],
    ["白", new Uint8ClampedArray(4000).fill(255)],
    ["模様", createPixels(5000, opaque)],
    ["1画素", createPixels(1, opaque)],
    ["透明な1画素", createPixels(1, () => 0)],
  ])("%s の画像では見つからないと伝える", async (_, data) => {
    await expect(extract(data, noop)).rejects.toThrow("見つかりませんでした");
  });

  it.each([5000, 0xffffffff])(
    "データ長 %d が画像の容量を超えていれば見つからないと伝える",
    async (dataLength) => {
      const data = createPixels(5000, opaque);
      embedLegacy(data, "a.txt", new Uint8Array(), dataLength);
      await expect(extract(data, noop)).rejects.toThrow("見つかりませんでした");
    },
  );
});

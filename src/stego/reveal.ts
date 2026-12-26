import { extract, type RatioCallback } from "./format";
import { extractLegacy } from "./legacy";
import { type HiddenFile, unpackFile } from "./payload";

/**
 * 対応しているすべての形式を順に試して、隠されたファイルを取り出す。
 * パスワードを入力していても、パスワードなしの画像なら取り出せる。
 */
export async function revealFile(
  pixels: Uint8ClampedArray,
  password: string,
  onProgress?: RatioCallback,
): Promise<HiddenFile> {
  const payload =
    (password && (await extract(pixels, password, onProgress))) ||
    (await extract(pixels, "", onProgress));
  if (payload) return unpackFile(payload);

  const legacyFile = extractLegacy(pixels);
  if (legacyFile) return legacyFile;

  throw new Error(
    password
      ? "データが見つからないか、パスワードが違います。埋め込み後に変換や圧縮をした画像からは取り出せません。"
      : "データが見つかりませんでした。パスワード付きで隠した画像なら、パスワードを入力してください。埋め込み後に変換や圧縮をした画像からは取り出せません。",
  );
}

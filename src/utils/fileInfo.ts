/**
 * ファイルの種類や大きさの判定と表示に使う関数群。
 */

import type { PreviewKind } from "@/types";

const VALID_IMAGE_TYPES = ["image/png", "image/jpeg", "image/heif"] as const;
const VALID_IMAGE_EXTS = ["png", "jpg", "jpeg", "heif"] as const;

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
    VALID_IMAGE_TYPES.includes(
      file.type as (typeof VALID_IMAGE_TYPES)[number],
    ) ||
    VALID_IMAGE_EXTS.includes(
      ext as (typeof VALID_IMAGE_EXTS)[number],
    )
  );
}

/**
 * フルファイル名（例: "photo.png"）から拡張子を取り出す。
 * ドットが先頭以外に無い場合は拡張子なしとして扱う（隠しファイル等の先頭ドットは無視）。
 */
export function getExtension(fileName: string): string {
  const lastDotIndex = fileName.lastIndexOf(".");
  return lastDotIndex <= 0 ? "" : fileName.slice(lastDotIndex + 1);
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

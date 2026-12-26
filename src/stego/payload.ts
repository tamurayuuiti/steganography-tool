/**
 * 埋め込む内容（ファイル名とファイル本体）の組み立てと圧縮。
 *
 * 内容: [NameLen (uint16)] [Name (UTF-8)] [Data]
 * 圧縮して小さくなる場合だけ、全体を raw deflate で圧縮する。
 */

export type Bytes = Uint8Array<ArrayBuffer>;

export interface PackedPayload {
  bytes: Bytes;
  compressed: boolean;
}

export interface HiddenFile {
  /** 拡張子を含むファイル名 */
  name: string;
  data: Bytes;
}

const NAME_LENGTH_BYTES = 2;

async function transform(
  bytes: Bytes,
  stream: CompressionStream | DecompressionStream,
): Promise<Bytes> {
  const output = new Blob([bytes]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(output).arrayBuffer());
}

export async function packFile({
  name,
  data,
}: HiddenFile): Promise<PackedPayload> {
  const nameBytes = new TextEncoder().encode(name);
  const raw = new Uint8Array(
    NAME_LENGTH_BYTES + nameBytes.length + data.length,
  );
  new DataView(raw.buffer).setUint16(0, nameBytes.length);
  raw.set(nameBytes, NAME_LENGTH_BYTES);
  raw.set(data, NAME_LENGTH_BYTES + nameBytes.length);

  const deflated = await transform(raw, new CompressionStream("deflate-raw"));
  return deflated.length < raw.length
    ? { bytes: deflated, compressed: true }
    : { bytes: raw, compressed: false };
}

export async function unpackFile({
  bytes,
  compressed,
}: PackedPayload): Promise<HiddenFile> {
  const raw = compressed
    ? await transform(bytes, new DecompressionStream("deflate-raw"))
    : bytes;
  const dataStart =
    NAME_LENGTH_BYTES + new DataView(raw.buffer).getUint16(0);
  return {
    name: new TextDecoder().decode(raw.subarray(NAME_LENGTH_BYTES, dataStart)),
    data: raw.slice(dataStart),
  };
}

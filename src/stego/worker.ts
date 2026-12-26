/**
 * 埋め込みと取り出しの計算を、画面とは別のスレッドで行う Web Worker。
 */

import { embed } from "./format";
import type { HiddenFile, PackedPayload } from "./payload";
import { revealFile } from "./reveal";

type Pixels = Uint8ClampedArray<ArrayBuffer>;

/** 依頼の種類ごとの入力と結果 */
export interface StegoTasks {
  embed: {
    input: { pixels: Pixels; payload: PackedPayload; password: string };
    output: Pixels;
  };
  reveal: {
    input: { pixels: Pixels; password: string };
    output: HiddenFile;
  };
  /** 取り出した結果が元のファイルと一致するか確かめる */
  verify: {
    input: { pixels: Pixels; file: File; password: string };
    output: boolean;
  };
}

export type StegoRequest = {
  [K in keyof StegoTasks]: { task: K; input: StegoTasks[K]["input"] };
}[keyof StegoTasks];

export type StegoResponse =
  | { type: "progress"; ratio: number }
  | { type: "done"; output: StegoTasks[keyof StegoTasks]["output"] }
  | { type: "error"; message: string };

function respond(response: StegoResponse, transfer: Transferable[] = []) {
  self.postMessage(response, { transfer });
}

async function run(request: StegoRequest): Promise<void> {
  const onProgress = (ratio: number) => respond({ type: "progress", ratio });

  switch (request.task) {
    case "embed": {
      const { pixels, payload, password } = request.input;
      await embed(pixels, payload, password, onProgress);
      respond({ type: "done", output: pixels }, [pixels.buffer]);
      break;
    }
    case "reveal": {
      const { pixels, password } = request.input;
      const file = await revealFile(pixels, password, onProgress);
      respond({ type: "done", output: file }, [file.data.buffer]);
      break;
    }
    case "verify": {
      const { pixels, file, password } = request.input;
      const revealed = await revealFile(pixels, password, onProgress);
      const original = new Uint8Array(await file.arrayBuffer());
      const matches =
        revealed.name === file.name &&
        revealed.data.length === original.length &&
        revealed.data.every((byte, i) => byte === original[i]);
      respond({ type: "done", output: matches });
      break;
    }
  }
}

self.addEventListener("message", (event: MessageEvent<StegoRequest>) => {
  run(event.data).catch((err: unknown) => {
    respond({
      type: "error",
      message: err instanceof Error ? err.message : String(err),
    });
  });
});

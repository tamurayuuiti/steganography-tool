import type { RatioCallback } from "./format";
import type { StegoRequest, StegoResponse, StegoTasks } from "./worker";

/**
 * Web Worker で計算を1つ実行する。
 * signal が中断されると、計算を止めて AbortError で失敗する。
 */
export function runStegoTask<K extends keyof StegoTasks>(
  task: K,
  input: StegoTasks[K]["input"],
  signal: AbortSignal,
  onProgress: RatioCallback,
): Promise<StegoTasks[K]["output"]> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const worker = new Worker(new URL("./worker.ts", import.meta.url), {
      type: "module",
    });

    const abort = () => {
      worker.terminate();
      reject(signal.reason);
    };
    const finish = () => {
      signal.removeEventListener("abort", abort);
      worker.terminate();
    };
    signal.addEventListener("abort", abort, { once: true });

    worker.addEventListener("message", (event: MessageEvent<StegoResponse>) => {
      const response = event.data;
      if (response.type === "progress") {
        onProgress(response.ratio);
        return;
      }
      finish();
      if (response.type === "done") {
        resolve(response.output as StegoTasks[K]["output"]);
      } else {
        reject(new Error(response.message));
      }
    });
    worker.addEventListener("error", () => {
      finish();
      reject(new Error("処理を続けられませんでした。メモリが足りない可能性があります。"));
    });

    worker.postMessage({ task, input } as StegoRequest);
  });
}

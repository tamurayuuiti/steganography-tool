import { useCallback, useEffect, useRef } from "react";

/**
 * 進行中の処理を1つだけに保つHook。
 * 新しい処理を始めるとき、入力が変わったとき、アンマウント時に、前の処理を中断する。
 */
export function useAbortable() {
  const controllerRef = useRef<AbortController | null>(null);

  const abort = useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
  }, []);

  /** 前の処理を中断し、新しい処理に渡す AbortSignal を返す */
  const begin = useCallback((): AbortSignal => {
    abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    return controller.signal;
  }, [abort]);

  useEffect(() => abort, [abort]);

  return { begin, abort };
}

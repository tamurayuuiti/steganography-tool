import { useCallback, useRef, useState } from "react";
import { drawImageToCanvas, loadImageFromFile } from "@/utils/imageFile";

interface UseImageSourceOptions {
  /** 読み込み済み画像が対応形式かを検証する（未指定なら検証しない） */
  validate?: (file: File) => boolean;
  /** 検証に失敗した場合のメッセージ（validate指定時に使用） */
  validationErrorMessage?: string;
  /** 読み込み完了時に呼ばれる（dataUrl: Canvas描画前のData URL, imgData: 取得結果） */
  onLoaded?: (dataUrl: string, imgData: ImageData) => void;
  /** 画像を読み込めなかったときに、表示用のメッセージとともに呼ばれる */
  onError?: (message: string) => void;
}

/**
 * 画像ファイルをアップロードし、非表示Canvasを経由してImageDataを取得するHook。
 *
 * 「埋め込み元画像」「抽出元画像」の両方で
 * FileReader → Image → Canvas → ImageData という同一フローが使われているため共通化した。
 * バリデーションの有無・読み込み完了後の処理（容量計算やプレビュー保持など）は
 * オプション・コールバックで吸収する。
 */
export function useImageSource({
  validate,
  validationErrorMessage,
  onLoaded,
  onError,
}: UseImageSourceOptions = {}) {
  const [fileName, setFileName] = useState<string>("");
  const [isLoaded, setIsLoaded] = useState<boolean>(false);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  // ImageData は巨大なピクセル配列を保持するため、再レンダリングの対象にせず ref で保持する
  const imageDataRef = useRef<ImageData | null>(null);

  const loadFile = useCallback(
    async (file: File) => {
      if (validate && !validate(file)) {
        if (validationErrorMessage) alert(validationErrorMessage);
        return;
      }

      setIsLoaded(false);
      imageDataRef.current = null;
      setFileName(`選択中: ${file.name}`);

      try {
        const { dataUrl, image } = await loadImageFromFile(file);

        const canvas = canvasRef.current;
        if (!canvas) return;

        const imgData = drawImageToCanvas(image, canvas);
        if (!imgData) throw new Error("Canvas を利用できません");

        imageDataRef.current = imgData;
        setIsLoaded(true);
        onLoaded?.(dataUrl, imgData);
      } catch (err) {
        console.error(err);
        setFileName("");
        onError?.(
          `「${file.name}」を読み込めませんでした。ブラウザが対応していない形式か、ファイルが壊れているか、画像が大きすぎる可能性があります。`,
        );
      }
    },
    [validate, validationErrorMessage, onLoaded, onError],
  );

  return {
    fileName,
    isLoaded,
    canvasRef,
    imageDataRef,
    loadFile,
  };
}

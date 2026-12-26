import { useCallback, useMemo, useRef, useState } from "react";
import { runStegoTask } from "@/stego/client";
import {
  formatExtractedSize,
  getExtension,
  getPreviewKind,
} from "@/utils/fileInfo";
import { useAbortable } from "@/hooks/useAbortable";
import { useImageSource } from "@/hooks/useImageSource";
import { useObjectUrls } from "@/hooks/useObjectUrls";
import { useProgress } from "@/hooks/useProgress";
import {
  formatImageDimensions,
  loadImageDimensions,
  readBlobAsText,
} from "@/utils/imageFile";
import type { ExtractedFile, PreviewClickHandler } from "@/types";
import FileDropZone from "./FileDropZone";
import PasswordField from "./PasswordField";
import ProgressBar from "./ProgressBar";
import { Alert, Badge, Button, Card, SectionLabel, StepDots } from "./ui";

interface ExtractCardProps {
  /** プレビュー画像クリック時に拡大モーダルを開く */
  onPreviewClick: PreviewClickHandler;
}

/**
 * 「見つける」フロー。画像選択 → 抽出実行 → 結果確認、という2ステップ
 * （埋め込みと異なり対象ファイル選択が無いため、見せ方も3段階のうち
 * 中間ステップを省いた構成にする）。
 */
function ExtractCard({ onPreviewClick }: ExtractCardProps) {
  const [imageError, setImageError] = useState<string>("");
  const {
    fileName: extractImageName,
    isLoaded: isExtractReady,
    canvasRef: extractCanvasRef,
    imageDataRef: extractImgDataRef,
    loadFile: loadExtractImage,
  } = useImageSource({ onError: (message) => setImageError(message) });

  // --- 抽出関連の状態 ---
  const [password, setPassword] = useState<string>("");
  const { begin: beginExtraction, abort: abortExtraction } = useAbortable();
  const {
    progress: extractProgress,
    start,
    updatePercent,
    finish,
    stopRunning,
    reset,
  } = useProgress();
  const [extractError, setExtractError] = useState<string>("");
  const [extractedFile, setExtractedFile] = useState<ExtractedFile | null>(
    null,
  );
  const [extractedImageDimensions, setExtractedImageDimensions] =
    useState<string>("");
  // プレビュー表示用のObject URL（画像・音声）
  const [extractedPreviewUrl, setExtractedPreviewUrl] = useState<string>("");
  // テキスト系ファイルのプレビュー内容
  const [extractedTextPreview, setExtractedTextPreview] = useState<string>("");
  // テキストプレビューのコピー完了表示（一時的）
  const [isCopied, setIsCopied] = useState(false);

  const extractImageInputRef = useRef<HTMLInputElement>(null);
  const { createUrl, revokeAll } = useObjectUrls();

  // --- 抽出: 結果のリセット ---
  const resetExtractResults = useCallback(() => {
    abortExtraction();
    reset();
    setExtractError("");
    setExtractedFile(null);
    setExtractedImageDimensions("");
    setExtractedPreviewUrl("");
    setExtractedTextPreview("");
    setIsCopied(false);
    revokeAll();
  }, [abortExtraction, reset, revokeAll]);

  // --- 抽出: 画像アップロード処理 ---
  const handleExtractImageUpload = useCallback(
    (file: File) => {
      resetExtractResults();
      setImageError("");
      void loadExtractImage(file);
    },
    [resetExtractResults, loadExtractImage],
  );

  // 現在の到達ステップ（StepDots表示用）: 0=画像待ち 1=実行可能 2=完了
  const currentStep = useMemo(() => {
    if (extractedFile) return 2;
    if (isExtractReady) return 1;
    return 0;
  }, [isExtractReady, extractedFile]);

  // --- 抽出: 実行処理 ---
  const startExtraction = useCallback(async () => {
    const imgData = extractImgDataRef.current;
    if (!imgData) {
      alert("画像がアップロードされていません。");
      return;
    }

    resetExtractResults();
    const signal = beginExtraction();
    start("データを探しています...");

    try {
      const { name, data } = await runStegoTask(
        "reveal",
        { pixels: imgData.data, password },
        signal,
        (ratio) => updatePercent(ratio * 100),
      );
      const result: ExtractedFile = {
        name,
        extension: getExtension(name),
        blob: new Blob([data]),
      };

      setExtractedFile(result);
      finish("見つかりました");

      // 抽出結果の形式に応じたプレビュー（画像/音声URL・テキスト内容・画像寸法）を生成する
      const kind = getPreviewKind(result.extension);

      if (kind === "image" || kind === "audio") {
        const objectUrl = createUrl(result.blob);
        setExtractedPreviewUrl(objectUrl);

        if (kind === "image") {
          const { width, height } = await loadImageDimensions(objectUrl);
          if (signal.aborted) return;
          setExtractedImageDimensions(formatImageDimensions(width, height));
        }
      } else if (kind === "text") {
        const text = await readBlobAsText(result.blob);
        if (signal.aborted) return;
        setExtractedTextPreview(text);
      }
    } catch (err) {
      // 入力が変わって中断した場合は、すでに表示をリセットしている
      if (signal.aborted) return;
      const message = err instanceof Error ? err.message : String(err);
      setExtractError(message);
      stopRunning();
      console.error(err);
    }
  }, [
    extractImgDataRef,
    password,
    resetExtractResults,
    beginExtraction,
    start,
    updatePercent,
    finish,
    stopRunning,
    createUrl,
  ]);

  // --- 抽出: ダウンロード処理 ---
  const downloadExtractedFile = useCallback(() => {
    if (!extractedFile) return;
    const link = document.createElement("a");
    // 種類を指定しないと、拡張子のないファイル名にブラウザが拡張子を補うことがある
    const objectUrl = createUrl(
      new Blob([extractedFile.blob], { type: "application/octet-stream" }),
    );
    link.href = objectUrl;
    link.download = extractedFile.name;
    link.click();
  }, [extractedFile, createUrl]);

  // --- 抽出: テキストプレビューのコピー処理 ---
  const copyTextPreview = useCallback(() => {
    void navigator.clipboard.writeText(extractedTextPreview).then(() => {
      setIsCopied(true);
      setTimeout(() => setIsCopied(false), 1800);
    });
  }, [extractedTextPreview]);

  const previewKind = extractedFile
    ? getPreviewKind(extractedFile.extension)
    : null;

  return (
    <Card className="p-6 sm:p-8">
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-plate-900 dark:text-white">
            画像から隠れたファイルを見つける
          </h2>
          <p className="mt-0.5 text-sm text-plate-500 dark:text-plate-400">
            画像を読み込み、隠れているデータを取り出します
          </p>
        </div>
        <StepDots total={3} current={currentStep} />
      </div>

      <div className="space-y-5">
        {/* ステップ1: 画像 */}
        <section>
          <SectionLabel index={1}>調べたい画像</SectionLabel>
          <FileDropZone
            title={
              isExtractReady ? "別の画像に変更する" : "画像をドラッグ＆ドロップ"
            }
            hint="このツールで埋め込んだ画像を指定してください"
            selectLabel="画像を選択"
            accept="image/png, image/jpeg, image/heif"
            onFileSelect={handleExtractImageUpload}
            inputRef={extractImageInputRef}
            isFilled={isExtractReady}
          >
            {extractImageName && (
              <p className="pointer-events-none mt-3 text-xs font-medium text-plate-600 dark:text-plate-300">
                {extractImageName.replace("選択中: ", "")}
              </p>
            )}
          </FileDropZone>
          {imageError && (
            <div className="mt-2.5">
              <Alert tone="rose">{imageError}</Alert>
            </div>
          )}
        </section>

        {/* ステップ2: 実行・結果 */}
        <section
          className={`border-t border-plate-100 pt-5 dark:border-plate-700 ${
            isExtractReady ? "" : "pointer-events-none opacity-40"
          }`}
        >
          <SectionLabel index={2}>抽出</SectionLabel>
          <div className="mb-5">
            <PasswordField
              label="パスワード"
              hint="パスワード付きで隠した画像の場合だけ入力してください。"
              value={password}
              onChange={setPassword}
            />
          </div>
          <Button
            size="lg"
            disabled={!isExtractReady || extractProgress.isRunning}
            onClick={startExtraction}
            className="w-full"
          >
            {extractProgress.isRunning ? "処理中..." : "データを抽出する"}
          </Button>

          <ProgressBar progress={extractProgress} />

          {extractError && (
            <div className="mt-3">
              <Alert tone="rose">{extractError}</Alert>
            </div>
          )}
        </section>

        {/* 結果セクション */}
        {extractedFile && (
          <section className="border-t border-plate-100 pt-5 dark:border-plate-700">
            <SectionLabel index={3}>見つかったファイル</SectionLabel>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Badge tone="teal">{extractedFile.name}</Badge>
              <Badge>{formatExtractedSize(extractedFile.blob.size)}</Badge>
              {extractedImageDimensions && (
                <Badge>{extractedImageDimensions}</Badge>
              )}
            </div>

            <div className="mt-4">
              {previewKind === "image" && extractedPreviewUrl && (
                <img
                  src={extractedPreviewUrl}
                  onClick={() => onPreviewClick(extractedPreviewUrl)}
                  alt="抽出された画像のプレビュー"
                  className="mx-auto max-h-72 w-full cursor-zoom-in rounded-lg bg-plate-100 object-contain dark:bg-plate-800"
                />
              )}
              {previewKind === "audio" && extractedPreviewUrl && (
                <audio
                  controls
                  src={extractedPreviewUrl}
                  className="w-full"
                />
              )}
              {previewKind === "text" && (
                <div className="relative">
                  <div className="max-h-72 overflow-y-auto rounded-lg border border-plate-200 bg-plate-50 p-3.5 text-left text-sm whitespace-pre-wrap text-plate-700 dark:border-plate-700 dark:bg-plate-900 dark:text-plate-300">
                    {extractedTextPreview}
                  </div>
                  <button
                    type="button"
                    onClick={copyTextPreview}
                    className="absolute top-2.5 right-2.5 rounded-md bg-white px-2.5 py-1 text-xs font-medium text-plate-600 shadow-sm transition-colors hover:bg-plate-100 dark:bg-plate-700 dark:text-plate-200 dark:hover:bg-plate-600"
                  >
                    {isCopied ? "コピーしました" : "コピー"}
                  </button>
                </div>
              )}
              {previewKind === "unsupported" && (
                <Alert tone="amber">
                  このファイル形式（{extractedFile.extension || "拡張子なし"}
                  ）はプレビューに対応していません。ダウンロードして確認してください。
                </Alert>
              )}
            </div>

            <Button
              variant="secondary"
              onClick={downloadExtractedFile}
              className="mt-4 w-full"
            >
              ダウンロード
            </Button>
          </section>
        )}
      </div>

      {/* 抽出処理用の非表示Canvas */}
      <canvas ref={extractCanvasRef} className="hidden" />
    </Card>
  );
}

export default ExtractCard;

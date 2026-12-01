import { TranscriptionSettingsError } from "./transcription-settings-error";
import {
  transcriptionText,
  transcriptionValue,
  useTranscriptionI18n,
  transcriptionErrorText,
} from "./i18n-transcription";
import { useEffect, useState } from "react";
import { CircleCheck, Download } from "lucide-react";
import { Button, Dialog, DialogBody, Select, SettingRow, Switch, toast } from "@tau/ui";
import {
  downloadModel,
  getModels,
  onDownloadProgress,
  type ModelInfo,
} from "@/commands/model-downloader";
import useSettingStore from "@/stores/useSettingStore";
import { openLLMSettingsSection, checkLLMOptimizationConfig } from "@/utils/transcription";
import { useQwenHardware } from "./useQwenHardware";
import { TranscriptionFields } from "./TranscriptionFields";
import {
  qwenModelId,
  requiredModels,
  type LocalTranscriptionSelection,
  type QwenModel,
} from "../../../shared/local-transcription";

/** 缺件时可直接改用的、所需资源已齐的同引擎选择 */
function downloadedAlternative(
  selection: LocalTranscriptionSelection,
  models: ModelInfo[]
): { selection: LocalTranscriptionSelection; label: string } | undefined {
  const ready = (next: LocalTranscriptionSelection) =>
    requiredModels(next, models).every(id => models.some(m => m.name === id && m.downloaded));
  const candidates: LocalTranscriptionSelection[] =
    selection.engine === "qwen"
      ? (["1.7B", "0.6B"] as QwenModel[]).map(qwenModel => ({ ...selection, qwenModel }))
      : models
          .filter(m => m.downloaded && !m.name.startsWith("qwen3-"))
          .map(m => ({ ...selection, currentModel: m.name }));
  const next = candidates.find(ready);
  if (!next) return;
  const id = next.engine === "qwen" ? qwenModelId(next.qwenModel) : next.currentModel;
  return { selection: next, label: models.find(m => m.name === id)?.label ?? id };
}

/** 本次转录的选择；音频笔记另有说话人区分与人数 */
export type MediaTranscriptionSelection = LocalTranscriptionSelection & {
  diarize?: boolean;
  /** 说话人数，不填自动判断 */
  speakerCount?: number;
};

interface Props {
  initialSelection: MediaTranscriptionSelection;
  onClose: () => void;
  onStart: (selection: MediaTranscriptionSelection) => void;
  /** 显示说话人区分选项（音频笔记） */
  speakers?: boolean;
}
export function TranscriptionOptionsDialog({
  initialSelection,
  onClose,
  onStart,
  speakers = false,
}: Props) {
  useTranscriptionI18n();

  const [selection, setSelection] = useState(initialSelection);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const hardware = useQwenHardware(selection.engine, models);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ id: string; percent: number } | null>(null);
  const [downloadFailed, setDownloadFailed] = useState(false);
  const [error, setError] = useState<string | { code: "modelsLoadFailed" }>("");
  const errorMessage =
    typeof error === "string" ? error : transcriptionText("error.modelsLoadFailed");
  const [reload, setReload] = useState(0);
  const llmReady = useSettingStore(s => checkLLMOptimizationConfig(s.setting).isConfigured);
  const source = useSettingStore(s => s.setting.transcription.downloadSource);
  useEffect(() => {
    let active = true;
    getModels()
      .then(result => {
        if (!active) return;
        if (result.success && result.data) setModels(result.data);
        else setError(result.error || { code: "modelsLoadFailed" });
      })
      .catch(e => {
        if (active) setError(String(e));
      });
    return () => {
      active = false;
    };
  }, [reload]);
  const required = requiredModels(selection, models);
  const missing = required.filter(id => !models.some(m => m.name === id && m.downloaded));
  const known = required.every(id => models.some(m => m.name === id));
  const canStart =
    known &&
    !missing.length &&
    !(selection.output === "subtitles" && selection.optimize && !llmReady);
  const llmBlocked = selection.output === "subtitles" && selection.optimize && !llmReady;
  const alternative = missing.length ? downloadedAlternative(selection, models) : undefined;
  const percentText = (percent: number) =>
    transcriptionText("download.percent", { percent: transcriptionValue(Math.round(percent)) });
  /** 下载所缺资源，全部就绪后直接开始本次转录 */
  async function downloadAndStart() {
    setBusy(true);
    setDownloadFailed(false);
    const unsubscribe = onDownloadProgress(event => {
      if (missing.includes(event.modelName))
        setProgress({ id: event.modelName, percent: event.percentage });
    });
    try {
      for (const id of missing) {
        const result = await downloadModel(id, source);
        if (!result.success)
          throw result.error ? new Error(result.error) : new TranscriptionSettingsError();
        setModels(prev => prev.map(m => (m.name === id ? { ...m, downloaded: true } : m)));
      }
      onClose();
      onStart(selection);
    } catch (e) {
      setDownloadFailed(true);
      toast.error(transcriptionErrorText(e));
    } finally {
      unsubscribe();
      setBusy(false);
      setProgress(null);
    }
  }
  return (
    <Dialog
      title={transcriptionText("ui.transcriptionOptionsForThisRun")}
      width={640}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {transcriptionText("ui.cancel")}
          </Button>
          {known && missing.length > 0 ? (
            <Button
              variant="primary"
              icon={Download}
              loading={busy}
              loadingText={
                progress ? percentText(progress.percent) : transcriptionText("download.preparing")
              }
              disabled={llmBlocked}
              onClick={() => void downloadAndStart()}
            >
              {transcriptionText(downloadFailed ? "ui.retryDownload" : "ui.downloadAndStart")}
            </Button>
          ) : (
            <Button
              variant="primary"
              disabled={busy || !canStart}
              onClick={() => {
                onClose();
                onStart(selection);
              }}
            >
              {transcriptionText("ui.startTranscription")}
            </Button>
          )}
        </>
      }
      open
      onOpenChange={open => {
        if (!open) onClose();
      }}
    >
      <DialogBody>
        <TranscriptionFields
          value={selection}
          models={models}
          hardware={hardware}
          onConfigureLLM={() => {
            onClose();
            openLLMSettingsSection();
          }}
          onChange={patch => setSelection(prev => ({ ...prev, ...patch }))}
        />
        {speakers && (
          <>
            <SettingRow
              title={transcriptionText("ui.speakers")}
              description={transcriptionText("ui.speakersHint")}
            >
              <Switch
                aria-label={transcriptionText("ui.speakers")}
                checked={!!selection.diarize}
                onCheckedChange={diarize => setSelection(prev => ({ ...prev, diarize }))}
              />
            </SettingRow>
            {selection.diarize && (
              <SettingRow title={transcriptionText("ui.speakerCount")}>
                <Select
                  aria-label={transcriptionText("ui.speakerCount")}
                  value={String(selection.speakerCount ?? 0)}
                  options={[0, 2, 3, 4, 5, 6].map(count => ({
                    value: String(count),
                    label: count
                      ? transcriptionText("ui.speakerCountValue", {
                          count,
                          number: transcriptionValue(count),
                        })
                      : transcriptionText("ui.speakerCountAuto"),
                  }))}
                  onValueChange={value =>
                    setSelection(prev => ({ ...prev, speakerCount: Number(value) || undefined }))
                  }
                />
              </SettingRow>
            )}
          </>
        )}
        {error && (
          <SettingRow title={errorMessage}>
            <Button
              size="sm"
              onClick={() => {
                setError("");
                setReload(n => n + 1);
              }}
            >
              {transcriptionText("ui.retry")}
            </Button>
          </SettingRow>
        )}
        {known && missing.length > 0 && (
          <div className="border-line-1 rounded-tau-sm mt-4 border px-3 py-2.5">
            <div className="text-tau-body text-ink-1 font-medium">
              {transcriptionText("ui.downloadBeforeStart", {
                count: transcriptionValue(missing.length),
              })}
            </div>
            <ul className="mt-1.5 flex flex-col gap-1">
              {required.map(id => {
                const model = models.find(m => m.name === id);
                const ready = !missing.includes(id);
                const status = ready
                  ? transcriptionText("ui.assetReady")
                  : progress?.id === id
                    ? percentText(progress.percent)
                    : transcriptionText("ui.assetMissing");
                return (
                  <li key={id} className="text-tau-meta flex items-center gap-2">
                    {ready ? (
                      <CircleCheck size={13} className="text-ok flex-none" />
                    ) : (
                      <Download size={13} className="text-ink-3 flex-none" />
                    )}
                    <span className="text-ink-1 min-w-0 flex-1 truncate">{model?.label ?? id}</span>
                    <span className="text-ink-3 tabular-nums">{model?.size}</span>
                    <span className="text-ink-2 w-20 text-right tabular-nums">{status}</span>
                  </li>
                );
              })}
            </ul>
            {alternative && !busy && (
              <button
                type="button"
                className="text-ink-2 hover:bg-hover -mx-[7px] mt-1.5 rounded-[7px] px-[7px] py-1 text-[12px]"
                onClick={() => setSelection(alternative.selection)}
              >
                {transcriptionText("ui.useDownloadedModel", { model: alternative.label })}
              </button>
            )}
          </div>
        )}
      </DialogBody>
    </Dialog>
  );
}

import { isElectron } from "@/electron";
import { isMainWindow } from "@/utils/window-role";
import { RemoteMediaPicker } from "@/components/OnlineMediaPicker/RemoteMediaPicker";
import { useCallback, useEffect, useState } from "react";
import { produce } from "immer";
import { MonitorPlay } from "lucide-react";
import type { JsonValue, SelectedVideoItem, VideoPickerSelection } from "@tau/plugins";
import { Button, Dialog, DialogBody, EmptyNote, UiProvider } from "@tau/ui";
import { PickerLifetime, usePickerSession } from "@/app/plugins/picker-session";
import { PluginComponentScope } from "@/app/plugins/component-scope";
import { validateVideoPickerSelection } from "@/app/plugins/video-registry";
import { savePluginVideoConfig } from "@/commands/plugin-video";
import { RecoverableBoundary } from "@/components/ErrorState";
import { useVideoPickerRegistration, useVideoProviderName } from "@/hooks/useVideoProviders";
import { openPage } from "@/services/page-navigation";
import { useVideoSelectorI18n } from "@/services/video-selector.i18n";
import useSettingStore from "@/stores/useSettingStore";

export interface OnlineVideoPickerResult {
  providerId: string;
  providerName: string;
  items: readonly SelectedVideoItem[];
  groupTitle?: string;
}

export interface OnlineVideoPickerSlotProps {
  providerId: string;
  multiple?: boolean;
  initialUrl?: string;
  embedded?: boolean;
  setLocked?: (locked: boolean) => void;
  onConfirm: (result: OnlineVideoPickerResult) => void | Promise<void>;
  onCancel: () => void;
}

const EMPTY_CONFIG: JsonValue = Object.freeze({});

/** 挂载视频提供方插件自绘的选片组件（隔离错误边界、提供配置读写与插件上下文）。 */
export function OnlineVideoPickerSlot(props: OnlineVideoPickerSlotProps) {
  const providerName = String(useVideoProviderName(props.providerId) ?? props.providerId);
  if (isElectron && !isMainWindow())
    return <RemoteMediaPicker {...props} kind="video" providerName={providerName} />;
  return <LocalOnlineVideoPickerSlot {...props} />;
}

function LocalOnlineVideoPickerSlot({
  providerId,
  multiple = true,
  initialUrl,
  embedded = false,
  setLocked,
  onConfirm,
  onCancel,
}: OnlineVideoPickerSlotProps) {
  const { t } = useVideoSelectorI18n();
  const registration = useVideoPickerRegistration(providerId);
  const providerName = String(useVideoProviderName(providerId) ?? providerId);
  const storedConfig = useSettingStore(
    state => (state.setting.onlineVideo.configurations[providerId] ?? EMPTY_CONFIG) as JsonValue
  );

  const saveConfig = useCallback(
    async (next: JsonValue) => {
      registration?.context.signal.throwIfAborted();
      await savePluginVideoConfig(providerId, next);
      useSettingStore.setState(state => ({
        setting: produce(state.setting, draft => {
          draft.onlineVideo.configurations[providerId] = next;
        }),
      }));
    },
    [providerId, registration]
  );

  const handleConfirm = useCallback(
    (selection: VideoPickerSelection) => {
      const validated = validateVideoPickerSelection(selection, multiple);
      return onConfirm({
        providerId,
        providerName: registration?.definition.name ?? providerName,
        items: validated.items,
        ...(validated.groupTitle ? { groupTitle: validated.groupTitle } : {}),
      });
    },
    [multiple, onConfirm, providerId, providerName, registration]
  );

  const session = usePickerSession(registration ?? providerId, setLocked, handleConfirm, onCancel);
  const { cancel: cancelPicker } = session;
  const openSettings = useCallback(() => {
    cancelPicker();
    void openPage("plugin-detail", { pluginId: providerId, tab: "settings" });
  }, [cancelPicker, providerId]);

  if (!registration) {
    return (
      <EmptyNote className="mt-0">{t("pickerUnavailable", { provider: providerName })}</EmptyNote>
    );
  }

  const Picker = registration.definition.picker;
  return (
    <RecoverableBoundary
      resetKeys={[providerId]}
      fallback={({ error, reset }) => (
        <div className="flex items-center gap-3">
          <EmptyNote className="mt-0 min-w-0 flex-1">
            {t("pickerFailed", {
              message: error instanceof Error ? error.message : String(error),
            })}
          </EmptyNote>
          <Button size="sm" variant="ghost" onClick={reset}>
            {t("retry")}
          </Button>
        </div>
      )}
    >
      <PickerLifetime release={session.release}>
        <UiProvider className="contents">
          <PluginComponentScope context={registration.context}>
            <Picker
              context={registration.context}
              config={storedConfig}
              saveConfig={saveConfig}
              openSettings={openSettings}
              multiple={multiple}
              initialUrl={initialUrl}
              embedded={embedded}
              setLocked={session.lock}
              onConfirm={session.confirm}
              onCancel={session.cancel}
            />
          </PluginComponentScope>
        </UiProvider>
      </PickerLifetime>
    </RecoverableBoundary>
  );
}

interface OnlineVideoSelectModalProps {
  /** 视频提供方插件 ID */
  providerId: string;
  open: boolean;
  /** 当前入口是否支持一次添加多个视频（白板为 false，其余入口默认为 true） */
  multiple?: boolean;
  initialUrl?: string;
  onCancel: () => void;
  onConfirm: (result: OnlineVideoPickerResult) => void | Promise<void>;
}

/** 宿主统一的选片弹窗外框：负责 Esc / 遮罩 / 尺寸 / 错误边界，内部选片完全交给插件 picker。 */
function LocalOnlineVideoSelectModal({
  providerId,
  open,
  multiple = true,
  initialUrl,
  onCancel,
  onConfirm,
}: OnlineVideoSelectModalProps) {
  const { t } = useVideoSelectorI18n();
  const registration = useVideoPickerRegistration(providerId);
  const fallbackName = useVideoProviderName(providerId);
  const name = registration?.definition.name ?? String(fallbackName ?? providerId);
  const [locked, setLocked] = useState(false);

  useEffect(() => {
    if (!open) setLocked(false);
  }, [open, providerId]);

  const Icon = registration?.definition.icon ?? MonitorPlay;
  const size = registration?.definition.pickerSize ?? "md";

  return (
    <Dialog
      open={open}
      onOpenChange={next => {
        if (!next && !locked) onCancel();
      }}
      title={name}
      icon={<Icon className="size-4" strokeWidth={1.75} />}
      size={size}
      locked={locked}
      footer={
        !registration ? (
          <Button variant="secondary" size="sm" onClick={onCancel}>
            {t("close")}
          </Button>
        ) : undefined
      }
    >
      <DialogBody>
        {open && (
          <OnlineVideoPickerSlot
            key={providerId}
            providerId={providerId}
            multiple={multiple}
            initialUrl={initialUrl}
            setLocked={setLocked}
            onConfirm={onConfirm}
            onCancel={onCancel}
          />
        )}
      </DialogBody>
    </Dialog>
  );
}

export default function OnlineVideoSelectModal(props: OnlineVideoSelectModalProps) {
  const providerName = String(useVideoProviderName(props.providerId) ?? props.providerId);
  if (isElectron && !isMainWindow())
    return <RemoteMediaPicker {...props} kind="video" providerName={providerName} />;
  return <LocalOnlineVideoSelectModal {...props} />;
}

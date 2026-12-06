import { isElectron } from "@/electron";
import { isMainWindow } from "@/utils/window-role";
import { RemoteMediaPicker } from "@/components/OnlineMediaPicker/RemoteMediaPicker";
import { useCallback, useEffect, useState } from "react";
import { produce } from "immer";
import { AudioLines } from "lucide-react";
import type { AudioPickerSelection, JsonValue, SelectedAudioItem } from "@tau/plugins";
import { Button, Dialog, DialogBody, EmptyNote, UiProvider } from "@tau/ui";
import { PickerLifetime, usePickerSession } from "@/app/plugins/picker-session";
import { PluginComponentScope } from "@/app/plugins/component-scope";
import { validateAudioPickerSelection } from "@/app/plugins/audio-registry";
import { savePluginAudioConfig } from "@/commands/plugin-audio";
import { RecoverableBoundary } from "@/components/ErrorState";
import { useAudioPickerRegistration, useAudioProviderName } from "@/hooks/useAudioProviders";
import { openPage } from "@/services/page-navigation";
import { useAudioSourceI18n } from "@/services/audio-source.i18n";
import useSettingStore from "@/stores/useSettingStore";

export interface OnlineAudioPickerResult {
  providerId: string;
  providerName: string;
  items: readonly SelectedAudioItem[];
  groupTitle?: string;
}

export interface OnlineAudioPickerSlotProps {
  providerId: string;
  multiple?: boolean;
  initialUrl?: string;
  embedded?: boolean;
  setLocked?: (locked: boolean) => void;
  onConfirm: (result: OnlineAudioPickerResult) => void | Promise<void>;
  onCancel: () => void;
}

const EMPTY_CONFIG: JsonValue = Object.freeze({});

/** 挂载音频提供方插件自绘的选音组件（隔离错误边界、提供配置读写与插件上下文）。 */
export function OnlineAudioPickerSlot(props: OnlineAudioPickerSlotProps) {
  const providerName = String(useAudioProviderName(props.providerId) ?? props.providerId);
  if (isElectron && !isMainWindow())
    return <RemoteMediaPicker {...props} kind="audio" providerName={providerName} />;
  return <LocalOnlineAudioPickerSlot {...props} />;
}

function LocalOnlineAudioPickerSlot({
  providerId,
  multiple = true,
  initialUrl,
  embedded = false,
  setLocked,
  onConfirm,
  onCancel,
}: OnlineAudioPickerSlotProps) {
  const { t } = useAudioSourceI18n();
  const registration = useAudioPickerRegistration(providerId);
  const providerName = String(useAudioProviderName(providerId) ?? providerId);
  const storedConfig = useSettingStore(
    state =>
      (state.setting.onlineAudio?.configurations?.[providerId] ??
        state.setting.onlineVideo?.configurations?.[providerId] ??
        EMPTY_CONFIG) as JsonValue
  );

  const saveConfig = useCallback(
    async (next: JsonValue) => {
      registration?.context.signal.throwIfAborted();
      await savePluginAudioConfig(providerId, next);
      useSettingStore.setState(state => ({
        setting: produce(state.setting, draft => {
          draft.onlineAudio = {
            configurations: { ...draft.onlineAudio?.configurations, [providerId]: next },
          };
        }),
      }));
    },
    [providerId, registration]
  );

  const handleConfirm = useCallback(
    (selection: AudioPickerSelection) => {
      const validated = validateAudioPickerSelection(selection, multiple);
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

interface OnlineAudioSelectModalProps {
  /** 音频提供方插件 ID */
  providerId: string;
  open: boolean;
  /** 当前入口是否支持一次添加多条音频（白板为 false，其余入口默认为 true） */
  multiple?: boolean;
  initialUrl?: string;
  onCancel: () => void;
  onConfirm: (result: OnlineAudioPickerResult) => void | Promise<void>;
}

/** 宿主统一的选音弹窗外框：负责 Esc / 遮罩 / 尺寸 / 错误边界，内部选音完全交给插件 picker。 */
function LocalOnlineAudioSelectModal({
  providerId,
  open,
  multiple = true,
  initialUrl,
  onCancel,
  onConfirm,
}: OnlineAudioSelectModalProps) {
  const { t } = useAudioSourceI18n();
  const registration = useAudioPickerRegistration(providerId);
  const fallbackName = useAudioProviderName(providerId);
  const name = registration?.definition.name ?? String(fallbackName ?? providerId);
  const [locked, setLocked] = useState(false);

  useEffect(() => {
    if (!open) setLocked(false);
  }, [open, providerId]);

  const Icon = registration?.definition.icon ?? AudioLines;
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
          <OnlineAudioPickerSlot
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

export default function OnlineAudioSelectModal(props: OnlineAudioSelectModalProps) {
  const providerName = String(useAudioProviderName(props.providerId) ?? props.providerId);
  if (isElectron && !isMainWindow())
    return <RemoteMediaPicker {...props} kind="audio" providerName={providerName} />;
  return <LocalOnlineAudioSelectModal {...props} />;
}

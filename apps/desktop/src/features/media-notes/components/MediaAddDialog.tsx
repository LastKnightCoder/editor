import { useMediaNoteI18n } from "@/components/MediaNote/i18n";
import { mediaNoteT } from "@/components/MediaNote/binding";
import { useEffect, useRef, useState } from "react";
import { FileAudio, FileVideo, FolderOpen, Globe, Mic, Plug } from "lucide-react";
import { Button, Checkbox, Dialog, DialogBody, Input, Loading, Select, cn, toast } from "@tau/ui";
import { selectFile } from "@/commands";
import OnlineVideoSelectModal, {
  type OnlineVideoPickerResult,
} from "@/components/OnlineVideoSelectModal";
import OnlineAudioSelectModal, {
  type OnlineAudioPickerResult,
} from "@/components/OnlineAudioSelectModal";
import { useVideoPickerProviders } from "@/hooks/useVideoProviders";
import { useAudioPickerProviders } from "@/hooks/useAudioProviders";
import { buildOnlineVideoMeta } from "@/types/online-video";
import { buildOnlineAudioMeta } from "@/types/online-audio";
import type { MediaFolderScanEntry, MediaNoteEntry, MediaNoteKind } from "@/types/media-note";
import { normalizeTags } from "@/utils/tags";
import { useMediaNoteMutations } from "../queries";

type AddTab = "local" | "remote" | "record";

const VIDEO_EXTS = ["mp4", "mov", "m4v", "mkv", "webm", "avi"];
const AUDIO_EXTS = ["mp3", "m4a", "wav", "ogg", "flac", "aac", "opus"];

export function MediaAddDialog({
  open,
  initialTab = "local",
  defaultTag = "",
  onOpenChange,
  onCreated,
  onStartRecording,
}: {
  open: boolean;
  initialTab?: AddTab;
  defaultTag?: string;
  onOpenChange: (open: boolean) => void;
  onCreated?: (entry: MediaNoteEntry) => void;
  onStartRecording: (title: string, tags: string[]) => Promise<void>;
}) {
  useMediaNoteI18n();
  const mutations = useMediaNoteMutations();
  const onlineGeneration = useRef(0);
  const handleOpenChange = (next: boolean) => {
    if (!next) onlineGeneration.current++;
    onOpenChange(next);
  };
  const [tab, setTab] = useState<AddTab>(initialTab);
  const [busy, setBusy] = useState(false);

  // 本地目录扫描态
  const [folderPath, setFolderPath] = useState("");
  const [scanList, setScanList] = useState<MediaFolderScanEntry[]>([]);
  const [scanCursor, setScanCursor] = useState<string>();
  const [scanSkipped, setScanSkipped] = useState(0);
  const scanGeneration = useRef(0);
  const cursorRef = useRef<string | undefined>(undefined);
  const [scanning, setScanning] = useState(false);
  const [mapSubdirs, setMapSubdirs] = useState(true);
  const [folderExtraTag, setFolderExtraTag] = useState(defaultTag);

  // 在线链接态
  const [remoteUrl, setRemoteUrl] = useState("");
  const [remoteKind, setRemoteKind] = useState<MediaNoteKind>("video");
  const [remoteTitle, setRemoteTitle] = useState("");
  const [remoteTag, setRemoteTag] = useState(defaultTag);

  const providers = useVideoPickerProviders();
  const audioProviders = useAudioPickerProviders();
  const [providerId, setProviderId] = useState("");
  const [pluginOpen, setPluginOpen] = useState(false);
  const [audioProviderId, setAudioProviderId] = useState("");
  const [audioPluginOpen, setAudioPluginOpen] = useState(false);
  useEffect(() => {
    if (!providers.some(({ definition }) => definition.id === providerId))
      setProviderId(providers[0]?.definition.id ?? "");
  }, [providers, providerId]);
  useEffect(() => {
    if (!audioProviders.some(({ definition }) => definition.id === audioProviderId))
      setAudioProviderId(audioProviders[0]?.definition.id ?? "");
  }, [audioProviders, audioProviderId]);
  // 实时录音态
  const [recTitle, setRecTitle] = useState("");
  const [recTag, setRecTag] = useState(defaultTag);

  const wasOpen = useRef(false);
  useEffect(() => {
    if (open && !wasOpen.current) {
      setFolderExtraTag(defaultTag);
      setRemoteTag(defaultTag);
      setRecTag(defaultTag);
    }
    wasOpen.current = open;
    if (!open) {
      onlineGeneration.current++;
      scanGeneration.current++;
      const cursor = cursorRef.current;
      cursorRef.current = undefined;
      setScanCursor(undefined);
      if (cursor) void mutations.commands.cancelMediaNoteFolderScan(cursor).catch(() => undefined);
    }
  }, [open, defaultTag, mutations.commands]);
  useEffect(
    () => () => {
      onlineGeneration.current++;
      scanGeneration.current++;
      if (cursorRef.current)
        void mutations.commands.cancelMediaNoteFolderScan(cursorRef.current).catch(() => undefined);
    },
    [mutations.commands]
  );

  const parseTagInput = (raw: string) =>
    normalizeTags(
      raw
        .split(/[,，]/)
        .map(s => s.trim())
        .filter(Boolean),
      { hierarchical: true }
    );

  const handlePickFiles = async () => {
    const picked = await selectFile({
      properties: ["openFile", "multiSelections"],
      filters: [
        {
          name: mediaNoteT("library.import.fileFilter"),
          extensions: [...VIDEO_EXTS, ...AUDIO_EXTS],
        },
      ],
    });
    if (!picked || picked.length === 0) return;
    setBusy(true);
    try {
      const tags = parseTagInput(folderExtraTag);
      let last: MediaNoteEntry | null = null;
      let added = 0;
      for (const filePath of picked) {
        const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
        const kind: MediaNoteKind = VIDEO_EXTS.includes(ext) ? "video" : "audio";
        const fileName = filePath.split(/[\\/]/).pop() ?? filePath;
        const title = fileName.replace(/\.[^.]+$/, "");
        const result = await mutations.createItem({
          kind,
          metaInfo: { type: "local", filePath },
          title,
          tags,
        });
        last = result;
        if (result.created) added++;
      }
      toast.success(
        mediaNoteT("library.import.filesAdded", { value1: added, value2: picked.length - added })
      );
      handleOpenChange(false);
      if (picked.length === 1 && last && mutations.isCurrent()) onCreated?.(last);
    } catch {
      toast.error(mediaNoteT("library.import.filesFailed"));
    } finally {
      setBusy(false);
    }
  };

  const scanFolder = async (dir: string, cursor?: string) => {
    const generation = ++scanGeneration.current;
    setScanning(true);
    const scanId = cursor ?? crypto.randomUUID();
    cursorRef.current = scanId;
    try {
      const result = await mutations.commands.scanMediaNoteFolder(dir, cursor, scanId);
      if (generation !== scanGeneration.current || !mutations.isCurrent()) {
        if (result.cursor)
          void mutations.commands.cancelMediaNoteFolderScan(result.cursor).catch(() => undefined);
        return;
      }
      setScanList(previous => (cursor ? [...previous, ...result.items] : result.items));
      setScanSkipped(previous => (cursor ? previous : 0) + result.skipped);
      cursorRef.current = result.cursor;
      setScanCursor(result.cursor);
      if (!cursor && result.items.length === 0 && !result.cursor)
        toast.info(mediaNoteT("library.import.emptyFolder"));
    } catch {
      if (generation === scanGeneration.current)
        toast.error(mediaNoteT("library.import.scanFailed"));
    } finally {
      if (generation === scanGeneration.current) setScanning(false);
    }
  };
  const handlePickFolder = async () => {
    const picked = await selectFile({ properties: ["openDirectory"] });
    const dir = picked?.[0];
    if (!dir || !mutations.isCurrent()) return;
    if (cursorRef.current) await mutations.commands.cancelMediaNoteFolderScan(cursorRef.current);
    setScanList([]);
    setScanSkipped(0);
    setFolderPath(dir);
    await scanFolder(dir);
  };

  const handleImportScanned = async () => {
    if (scanList.length === 0) return;
    setBusy(true);
    try {
      const res = await mutations.importFolderItems(
        scanList,
        mapSubdirs,
        parseTagInput(folderExtraTag)
      );
      toast.success(
        mediaNoteT("library.import.folderAdded", { value1: res.imported }) +
          (res.skipped > 0
            ? mediaNoteT("library.import.folderSkipped", { value1: res.skipped })
            : "")
      );
      setScanList([]);
      setFolderPath("");
      handleOpenChange(false);
    } catch {
      toast.error(mediaNoteT("library.import.folderFailed"));
    } finally {
      setBusy(false);
    }
  };

  const handleAddRemote = async () => {
    const url = remoteUrl.trim();
    if (!url) return;
    setBusy(true);
    try {
      const entry = await mutations.createItem({
        kind: remoteKind,
        metaInfo: { type: "remote", url },
        title: remoteTitle.trim() || undefined,
        tags: parseTagInput(remoteTag),
      });
      toast.success(mediaNoteT("library.add.done", { value1: entry.title }));
      setRemoteUrl("");
      setRemoteTitle("");
      handleOpenChange(false);
      if (mutations.isCurrent()) onCreated?.(entry);
    } catch {
      toast.error(mediaNoteT("library.add.linkFailed"));
    } finally {
      setBusy(false);
    }
  };

  const handleOnlineVideoConfirm = async (payload: OnlineVideoPickerResult) => {
    const generation = ++onlineGeneration.current;
    const current = () => generation === onlineGeneration.current && mutations.isCurrent();
    if (!current()) return;
    const tags = parseTagInput(remoteTag);
    if (payload.items.length === 1) {
      const selected = payload.items[0];
      const metaInfo = buildOnlineVideoMeta(
        payload.providerId,
        selected.ref,
        selected.title,
        selected.cover
      );
      const result = await mutations.createItem({
        kind: "video",
        metaInfo,
        title: selected.title,
        tags,
      });
      if (!current()) return;
      setPluginOpen(false);
      if (!result.created) {
        toast.info(mediaNoteT("library.plugin.duplicateSkipped"));
        return;
      }
      if (!mutations.isCurrent()) return;
      handleOpenChange(false);
      onCreated?.(result);
      return;
    }

    let added = 0;
    for (const selected of payload.items) {
      if (!current()) return;
      const metaInfo = buildOnlineVideoMeta(
        payload.providerId,
        selected.ref,
        selected.title,
        selected.cover
      );
      const result = await mutations.createItem({
        kind: "video",
        title: selected.title,
        tags,
        metaInfo,
      });
      if (result.created) added += 1;
    }
    if (!current()) return;
    setPluginOpen(false);
    toast.success(mediaNoteT("library.add.onlineDone", { value1: added }));
    handleOpenChange(false);
  };
  const handleOnlineAudioConfirm = async (payload: OnlineAudioPickerResult) => {
    const generation = ++onlineGeneration.current;
    const current = () => generation === onlineGeneration.current && mutations.isCurrent();
    if (!current()) return;
    const tags = parseTagInput(remoteTag);
    if (payload.items.length === 1) {
      const selected = payload.items[0];
      const metaInfo = buildOnlineAudioMeta(
        payload.providerId,
        selected.ref,
        selected.title,
        selected.cover
      );
      const result = await mutations.createItem({
        kind: "audio",
        metaInfo,
        title: selected.title,
        tags,
      });
      if (!current()) return;
      setAudioPluginOpen(false);
      if (!result.created) {
        toast.info(mediaNoteT("library.plugin.duplicateSkipped"));
        return;
      }
      if (!mutations.isCurrent()) return;
      handleOpenChange(false);
      onCreated?.(result);
      return;
    }

    let added = 0;
    for (const selected of payload.items) {
      if (!current()) return;
      const metaInfo = buildOnlineAudioMeta(
        payload.providerId,
        selected.ref,
        selected.title,
        selected.cover
      );
      const result = await mutations.createItem({
        kind: "audio",
        title: selected.title,
        tags,
        metaInfo,
      });
      if (result.created) added += 1;
    }
    if (!current()) return;
    setAudioPluginOpen(false);
    toast.success(mediaNoteT("library.add.onlineDone", { value1: added }));
    handleOpenChange(false);
  };

  const handleStartRec = async () => {
    setBusy(true);
    try {
      await onStartRecording(recTitle.trim(), parseTagInput(recTag));
      handleOpenChange(false);
    } finally {
      setBusy(false);
    }
  };

  const freshCount = scanList.filter(i => !i.duplicate).length;
  const dupCount = scanList.length - freshCount;

  const tabs: Array<{ key: AddTab; label: string; icon: typeof FolderOpen }> = [
    { key: "local", label: mediaNoteT("library.add.localTab"), icon: FolderOpen },
    { key: "remote", label: mediaNoteT("library.add.linkTab"), icon: Globe },
    { key: "record", label: mediaNoteT("library.add.recordingTab"), icon: Mic },
  ];

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={handleOpenChange}
        title={mediaNoteT("library.add.title")}
        width={580}
        footer={
          <div className="flex items-center justify-between gap-2">
            <span className="text-ink-3 text-[11px]">
              {mediaNoteT("library.add.initialStatus")}
            </span>
            <div className="flex gap-2">
              <Button variant="ghost" size="sm" onClick={() => handleOpenChange(false)}>
                {mediaNoteT("library.cancel")}
              </Button>
              {tab === "local" && scanList.length > 0 && (
                <Button
                  variant="primary"
                  size="sm"
                  loading={busy}
                  disabled={scanning}
                  onClick={() => void handleImportScanned()}
                >
                  {freshCount > 0 ? (
                    <>
                      {mediaNoteT("library.import.action")}
                      {freshCount} {mediaNoteT("library.import.newFiles")}
                    </>
                  ) : (
                    mediaNoteT("library.import.recheck")
                  )}
                  {dupCount > 0
                    ? mediaNoteT("library.import.duplicates", { value1: dupCount })
                    : ""}
                </Button>
              )}
              {tab === "remote" && (
                <Button
                  variant="primary"
                  size="sm"
                  loading={busy}
                  disabled={!remoteUrl.trim()}
                  onClick={() => void handleAddRemote()}
                >
                  {mediaNoteT("library.add.linkConfirm")}
                </Button>
              )}
              {tab === "record" && (
                <Button
                  variant="primary"
                  size="sm"
                  loading={busy}
                  onClick={() => void handleStartRec()}
                >
                  {mediaNoteT("library.recording.start")}
                </Button>
              )}
            </div>
          </div>
        }
      >
        <div className="border-line-1 flex gap-1 border-b px-5">
          {tabs.map(t => {
            const Icon = t.icon;
            const active = tab === t.key;
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => setTab(t.key)}
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1.5 border-b-2 px-3 py-2 text-xs transition-colors",
                  active
                    ? "border-accent text-accent-text font-semibold"
                    : "border-transparent text-ink-2 hover:text-ink-1"
                )}
              >
                <Icon className="size-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>

        <DialogBody className="space-y-3.5 text-xs">
          {tab === "local" && (
            <>
              <div className="border-line-2 bg-surface rounded-tau-md flex flex-col items-center gap-2 border border-dashed px-4 py-4 text-center">
                <div className="text-ink-1 font-medium">
                  {mediaNoteT("library.import.chooseDescription")}
                </div>
                <div className="text-ink-3 text-[11px]">
                  {mediaNoteT("library.import.pathHint")}
                </div>
                <div className="mt-1 flex gap-2">
                  <Button
                    size="sm"
                    variant="primary"
                    loading={busy}
                    onClick={() => void handlePickFiles()}
                  >
                    {mediaNoteT("library.import.chooseFiles")}
                  </Button>
                  <Button size="sm" loading={scanning} onClick={() => void handlePickFolder()}>
                    <FolderOpen className="size-3.5" />
                    {mediaNoteT("library.import.chooseFolder")}
                  </Button>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <Checkbox
                  checked={mapSubdirs}
                  onChange={e => setMapSubdirs(e.target.checked)}
                  label={mediaNoteT("library.import.mapFolders")}
                />
                <div className="flex items-center gap-2">
                  <span className="text-ink-3">{mediaNoteT("library.import.extraTags")}</span>
                  <Input
                    size="sm"
                    className="w-[180px]"
                    value={folderExtraTag}
                    onChange={e => setFolderExtraTag(e.target.value)}
                    placeholder={mediaNoteT("library.import.tagsPlaceholder")}
                  />
                </div>
              </div>

              {scanning && (
                <div className="py-2">
                  <Loading minHeight={36} label={mediaNoteT("library.import.scanning")} />
                </div>
              )}

              {scanCursor && (
                <Button
                  size="sm"
                  loading={scanning}
                  disabled={busy}
                  onClick={() => void scanFolder(folderPath, scanCursor)}
                >
                  {mediaNoteT("library.import.continueScan")}
                </Button>
              )}
              {scanSkipped > 0 && (
                <p className="text-warn">
                  {mediaNoteT("library.import.skippedStart")}
                  {scanSkipped} {mediaNoteT("library.import.skippedEnd")}
                </p>
              )}
              {folderPath && !scanning && (
                <div className="space-y-1.5">
                  <div className="text-ink-3 flex items-center justify-between text-[11px]">
                    <span className="truncate" title={folderPath}>
                      {mediaNoteT("library.import.folderLabel")}
                      {folderPath}
                    </span>
                    <span>
                      {mediaNoteT("library.import.found")}
                      {scanList.length} {mediaNoteT("library.import.newCount")}
                      {freshCount} {mediaNoteT("library.import.duplicateCount")}
                      {dupCount}）
                    </span>
                  </div>
                  {scanList.length > 0 && (
                    <div className="border-line-1 divide-line-1 rounded-tau-md max-h-[200px] divide-y overflow-y-auto border">
                      {scanList.map(item => (
                        <div
                          key={item.filePath}
                          className={cn(
                            "flex items-center justify-between gap-2 px-3 py-2",
                            item.duplicate && "opacity-55"
                          )}
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            {item.kind === "video" ? (
                              <FileVideo className="text-ink-3 size-3.5 shrink-0" />
                            ) : (
                              <FileAudio className="text-ink-3 size-3.5 shrink-0" />
                            )}
                            <div className="min-w-0">
                              <div className="text-ink-1 truncate font-medium">{item.fileName}</div>
                              {mapSubdirs && item.mappedTags.length > 0 && (
                                <div className="text-ink-3 truncate text-[11px]">
                                  {mediaNoteT("library.tags.labelPrefix")}
                                  {item.mappedTags.join(", ")}
                                </div>
                              )}
                            </div>
                          </div>
                          <span
                            className={cn(
                              "shrink-0 rounded-full px-2 py-0.5 text-[11px]",
                              item.duplicate
                                ? "bg-hover text-ink-3"
                                : "bg-ok-soft text-ok font-medium"
                            )}
                          >
                            {item.duplicate
                              ? mediaNoteT("library.import.duplicate")
                              : mediaNoteT("library.import.pending")}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {tab === "remote" && (
            <div className="space-y-3">
              {(providers.length > 0 || audioProviders.length > 0) && (
                <div className="space-y-1.5">
                  <span className="text-ink-2 block font-medium">
                    {mediaNoteT("library.plugin.section")}
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    {providers.map(({ definition }) => {
                      const Icon = definition.icon ?? Plug;
                      return (
                        <Button
                          key={`v:${definition.id}`}
                          size="sm"
                          onClick={() => {
                            setProviderId(definition.id);
                            setPluginOpen(true);
                          }}
                        >
                          <Icon className="size-3.5" />
                          {definition.name}
                        </Button>
                      );
                    })}
                    {audioProviders.map(({ definition }) => {
                      const Icon = definition.icon ?? Plug;
                      return (
                        <Button
                          key={`a:${definition.id}`}
                          size="sm"
                          onClick={() => {
                            setAudioProviderId(definition.id);
                            setAudioPluginOpen(true);
                          }}
                        >
                          <Icon className="size-3.5" />
                          {definition.name}
                        </Button>
                      );
                    })}
                  </div>
                </div>
              )}
              <label className="block space-y-1">
                <span className="text-ink-2 font-medium">
                  {mediaNoteT("library.add.directLink")}
                </span>
                <Input
                  size="sm"
                  value={remoteUrl}
                  onChange={e => setRemoteUrl(e.target.value)}
                  placeholder={mediaNoteT("library.add.urlPlaceholder")}
                />
              </label>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <span className="text-ink-2 block font-medium">
                    {mediaNoteT("library.kind.label")}
                  </span>
                  <Select<MediaNoteKind>
                    size="sm"
                    aria-label={mediaNoteT("library.kind.label")}
                    value={remoteKind}
                    options={[
                      { value: "video", label: mediaNoteT("library.kind.video") },
                      { value: "audio", label: mediaNoteT("library.kind.audio") },
                    ]}
                    onValueChange={setRemoteKind}
                  />
                </div>
                <label className="block space-y-1">
                  <span className="text-ink-2 font-medium">
                    {mediaNoteT("library.add.initialTags")}
                  </span>
                  <Input
                    size="sm"
                    value={remoteTag}
                    onChange={e => setRemoteTag(e.target.value)}
                    placeholder={mediaNoteT("library.tags.placeholder")}
                  />
                </label>
              </div>
              <label className="block space-y-1">
                <span className="text-ink-2 font-medium">
                  {mediaNoteT("library.add.optionalTitle")}
                </span>
                <Input
                  size="sm"
                  value={remoteTitle}
                  onChange={e => setRemoteTitle(e.target.value)}
                  placeholder={mediaNoteT("library.add.titlePlaceholder")}
                />
              </label>
            </div>
          )}

          {tab === "record" && (
            <div className="space-y-3">
              <label className="block space-y-1">
                <span className="text-ink-2 font-medium">
                  {mediaNoteT("library.recording.optionalTitle")}
                </span>
                <Input
                  size="sm"
                  value={recTitle}
                  onChange={e => setRecTitle(e.target.value)}
                  placeholder={mediaNoteT("library.recording.titlePlaceholder")}
                />
              </label>
              <label className="block space-y-1">
                <span className="text-ink-2 font-medium">
                  {mediaNoteT("library.add.initialTags")}
                </span>
                <Input
                  size="sm"
                  value={recTag}
                  onChange={e => setRecTag(e.target.value)}
                  placeholder={mediaNoteT("library.recording.tagsPlaceholder")}
                />
              </label>
              <p className="text-ink-3 m-0 leading-relaxed">
                {mediaNoteT("library.recording.description")}
              </p>
            </div>
          )}
        </DialogBody>
      </Dialog>
      {providerId && (
        <OnlineVideoSelectModal
          providerId={providerId}
          open={pluginOpen && open}
          initialUrl={remoteUrl}
          onCancel={() => {
            onlineGeneration.current++;
            setPluginOpen(false);
          }}
          onConfirm={result => {
            const pending = handleOnlineVideoConfirm(result);
            const generation = onlineGeneration.current;
            return pending.catch(error => {
              if (generation === onlineGeneration.current && mutations.isCurrent())
                toast.error(mediaNoteT("library.add.linkFailed"));
              throw error;
            });
          }}
        />
      )}
      {audioProviderId && (
        <OnlineAudioSelectModal
          providerId={audioProviderId}
          open={audioPluginOpen && open}
          initialUrl={remoteUrl}
          onCancel={() => {
            onlineGeneration.current++;
            setAudioPluginOpen(false);
          }}
          onConfirm={result => {
            const pending = handleOnlineAudioConfirm(result);
            const generation = onlineGeneration.current;
            return pending.catch(error => {
              if (generation === onlineGeneration.current && mutations.isCurrent())
                toast.error(mediaNoteT("library.add.linkFailed"));
              throw error;
            });
          }}
        />
      )}
    </>
  );
}

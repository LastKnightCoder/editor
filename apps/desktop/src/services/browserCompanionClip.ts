import type { Descendant } from "slate";
import type {
  ClipArchiveRecord,
  ClipEventNotification,
  ClipStartParams,
  ClipStartResult,
  ClipUploadImageParams,
} from "@tau/shared/browser-companion";
import type { LibraryFileContext } from "@/commands/contracts/library-storage";
import { invoke, on, send } from "@/electron";
import { uploadResource } from "@/hooks/useUploadResource";
import { Role } from "@/constants";
import { buildWebClipConvertPrompt } from "@/constants/prompts/web-clip";
import { piStreamChat, type PiChatHandle, piTextOf } from "./piLLM";
import { webClipTaskRunner } from "./webClipTaskRunner";
import useSettingStore from "@/stores/useSettingStore";
import { normalizeThinkTaggedText } from "@/utils/thinkTagNormalizer";
import { getMarkdown, importFromMarkdown } from "@/utils/markdown";
import { createSmartExtractProvider } from "@/utils/web-clipper/providers";
import { collectClipStream } from "@/utils/web-clipper/stream";
import { clipText } from "./browserCompanionClip.i18n";

let installed = false;
const handles = new Map<string, PiChatHandle>();
const emit = (event: ClipEventNotification) => send("browser-bridge:clip-event", event);
const failure = (taskId: string, url: string, error: unknown, cancelled?: boolean) =>
  emit({
    taskId,
    url,
    type: "error",
    cancelled,
    error: error instanceof Error ? error.message : clipText("failed"),
  });

/** 图片地址只能改图片节点，正文、代码和普通链接保持原样。 */
export function clipNodes(markdown: string, imageMap?: Record<string, string>): Descendant[] {
  const nodes = importFromMarkdown(markdown, ["yaml"]);
  const visit = (items: Descendant[]) => {
    for (const node of items) {
      if ("children" in node) {
        const image = node as unknown as { type: string; url?: string; src?: string };
        if (image.type === "image") {
          if (image.url && imageMap?.[image.url]) image.url = imageMap[image.url];
          if (image.src && imageMap?.[image.src]) image.src = imageMap[image.src];
        }
        visit(node.children);
      }
    }
  };
  visit(nodes);
  return nodes;
}

const annotationsMarkdown = (p: ClipStartParams) =>
  p.annotations?.length
    ? `## ${clipText("annotations")}\n\n${p.annotations
        .map(
          item =>
            `${item.text
              .split("\n")
              .map(line => `> ${line}`)
              .join("\n")}\n\n${item.note}`
        )
        .join("\n\n")}`
    : "";

async function execute(
  taskId: string,
  params: ClipStartParams,
  context: LibraryFileContext
): Promise<ClipStartResult> {
  const settings = useSettingStore.getState().setting;
  const usage = settings.llmUsageSettings.webClip;
  const provider = settings.llmProviders.find(item => item.id === usage?.providerId);
  const model = provider?.models?.find(item => item.id === usage?.modelId);
  if (params.engine === "llm" && (!provider || !model)) throw new Error(clipText("modelMissing"));
  const annotationMd = annotationsMarkdown(params);
  const noteNodes =
    params.target === "project"
      ? [...(params.noteNodes ?? []), ...(annotationMd ? clipNodes(annotationMd) : [])]
      : [];
  const quickMarkdown =
    params.engine === "smart"
      ? await collectClipStream(
          createSmartExtractProvider().clip({
            html: params.html,
            url: params.url,
            title: params.title,
            options: { smartExtractClean: true },
          })
        )
      : undefined;
  if (params.engine === "smart" && !quickMarkdown?.trim()) throw new Error(clipText("empty"));
  const prepared = await invoke<{ projectItemId?: number }>("browser-companion:clip-prepare", {
    taskId,
    noteNodes,
    noteTitle: clipText("notes"),
  });
  const save = async (markdown: string) => {
    if (!markdown.trim()) throw new Error(clipText("empty"));
    let nodes = clipNodes(markdown, params.imageMap);
    if (params.target !== "project") {
      nodes = [
        ...(params.target === "card" && params.title
          ? [
              {
                type: "header",
                level: 1,
                children: [{ type: "formatted", text: params.title }],
              } as Descendant,
            ]
          : []),
        ...nodes,
        ...(annotationMd ? clipNodes(annotationMd) : []),
        {
          type: "paragraph",
          children: [
            { type: "formatted", text: `${clipText("source")}: ` },
            {
              type: "link",
              url: params.url,
              children: [{ type: "formatted", text: params.title || params.url }],
            },
          ],
        } as Descendant,
      ];
    }
    const finalMarkdown = getMarkdown(nodes);
    const result = await invoke<{
      archive: ClipArchiveRecord;
      webClipId?: number;
      contentId?: number;
    }>("browser-companion:clip-save", {
      taskId,
      nodes,
      markdown: finalMarkdown,
    });
    return { ...result, markdown: finalMarkdown };
  };
  if (params.engine === "smart") {
    if (!quickMarkdown) throw new Error(clipText("empty"));
    return { status: "done", archive: (await save(quickMarkdown)).archive };
  }
  if (params.target === "project") {
    if (!prepared.projectItemId) throw new Error(clipText("failed"));
    const projectItemId = prepared.projectItemId;
    let lastEmit = 0;
    const offProgress = webClipTaskRunner.onProgress(data => {
      if (data.taskId !== taskId || Date.now() - lastEmit < 250) return;
      lastEmit = Date.now();
      emit({ taskId, url: params.url, type: "progress", chars: data.markdown.length });
    });
    const cleanup = () => {
      offProgress();
      offComplete();
      offError();
    };
    const offComplete = webClipTaskRunner.onComplete(data => {
      if (data.taskId === taskId) cleanup();
    });
    const offError = webClipTaskRunner.onError(data => {
      if (data.taskId === taskId) {
        cleanup();
        failure(taskId, params.url, new Error(data.error), data.cancelled);
      }
    });
    try {
      await webClipTaskRunner.start(
        {
          projectItemId,
          html: params.html,
          url: params.url,
          title: params.title,
          translateToChinese: params.translateToChinese,
        },
        {
          taskId,
          scope: context,
          save: async markdown => {
            const saved = await save(markdown);
            if (!saved.webClipId || !saved.contentId) throw new Error(clipText("failed"));
            return {
              webClipId: saved.webClipId,
              contentId: saved.contentId,
              markdown: saved.markdown,
            };
          },
        }
      );
    } catch (error) {
      cleanup();
      throw error;
    }
  } else {
    if (!provider || !model) throw new Error(clipText("modelMissing"));
    let lastEmit = 0;
    const handle = piStreamChat(
      {
        provider,
        model,
        ...(usage?.thinkingLevel ? { thinking: usage.thinkingLevel } : {}),
        source: { feature: "webClip", library: context.databaseName },
        messages: [
          {
            role: Role.System,
            content: [
              {
                type: "text",
                text: buildWebClipConvertPrompt(params.url, Boolean(params.translateToChinese)),
              },
            ],
          },
          { role: Role.User, content: [{ type: "text", text: params.html }] },
        ],
      },
      event => {
        if (
          (event.type === "text_delta" || event.type === "text_end") &&
          Date.now() - lastEmit >= 250
        ) {
          lastEmit = Date.now();
          emit({
            taskId,
            url: params.url,
            type: "progress",
            chars: normalizeThinkTaggedText(piTextOf(event.partial)).content.length,
          });
        }
      }
    );
    handles.set(taskId, handle);
    void handle.result
      .then(async result => {
        if (result.aborted) {
          failure(taskId, params.url, new Error(clipText("cancelled")), true);
          return;
        }
        if (!result.ok) throw new Error(result.error || clipText("failed"));
        await save(normalizeThinkTaggedText(result.text).content);
      })
      .catch(error => failure(taskId, params.url, error))
      .finally(() => handles.delete(taskId));
  }
  return { status: "running", taskId };
}

export function installBrowserCompanionClipBridge(): void {
  if (installed) return;
  installed = true;
  on(
    "browser-bridge:clip-upload-image",
    async (
      _event: unknown,
      payload: { requestId: string; params: ClipUploadImageParams; context: LibraryFileContext }
    ) => {
      try {
        const binary = atob(payload.params.dataBase64);
        const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
        const file = new File([bytes], payload.params.fileName, { type: payload.params.mimeType });
        const url = await uploadResource(file, undefined, payload.context);
        if (!url) throw new Error(clipText("failed"));
        send("browser-bridge:clip-result", { requestId: payload.requestId, result: { url } });
      } catch (error) {
        send("browser-bridge:clip-result", {
          requestId: payload.requestId,
          error: error instanceof Error ? error.message : clipText("failed"),
        });
      }
    }
  );
  on(
    "browser-bridge:clip-start",
    async (
      _event: unknown,
      payload: {
        requestId: string;
        taskId: string;
        params: ClipStartParams;
        context: LibraryFileContext;
      }
    ) => {
      try {
        const result = await execute(payload.taskId, payload.params, payload.context);
        send("browser-bridge:clip-result", { requestId: payload.requestId, result });
      } catch (error) {
        failure(payload.taskId, payload.params.url, error);
        send("browser-bridge:clip-result", {
          requestId: payload.requestId,
          error: error instanceof Error ? error.message : clipText("failed"),
        });
      }
    }
  );
  on("browser-bridge:clip-cancel", (_event: unknown, { taskId }: { taskId: string }) => {
    handles.get(taskId)?.cancel();
    handles.delete(taskId);
    webClipTaskRunner.cancelTask(taskId);
  });
  addEventListener("beforeunload", () => {
    for (const handle of handles.values()) handle.cancel();
    handles.clear();
  });
}

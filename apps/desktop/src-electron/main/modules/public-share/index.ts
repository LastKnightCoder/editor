/**
 * 公开分享模块装配：Electron 依赖（net.fetch、safeStorage、userData）与资料库读取接到
 * PublicShareService，IPC 一律经 libraryRequestHandler 绑定发起请求的资料库。
 */
import { app, BrowserWindow, ipcMain, net, safeStorage } from "electron";
import { createHash } from "node:crypto";
import { hostname } from "node:os";
import path, { basename, join } from "node:path";
import type Database from "better-sqlite3";
import type { PluginRenderContext } from "@tau/plugins/rendering";
import type { Descendant } from "slate";
import type { PublicShareDecisions, PublicShareTarget } from "@/types/public-share";
import { EProjectItemType } from "@/types/project";
import type { Module } from "../../types/module";
import PathUtil from "../../utils/PathUtil";
import {
  databaseForLibraryRequest,
  libraryRequestHandler,
} from "../../services/library-storage/request";
import { libraryRegistry } from "../../services/library-storage/host";
import { resourceContextForLocation } from "../../services/library-storage/resource-context";
import { readPublishPlugins } from "../../services/plugin-publish";
import { PluginUpdates } from "../../services/plugin-updates";
import CardTable from "../tables/card";
import ArticleTable from "../tables/article";
import ProjectTable from "../tables/project";
import PluginElementResourcesTable from "../tables/plugin-element-resources";
import { ContentIdentityTable } from "../tables/content-identity";
import collaboration from "../collaboration";
import { contentSession } from "../collaboration/content-sessions";
import { getLocalContentRuntime } from "../content-runtime/composition";
import { createPublishContentResolver } from "../publish-project-card-list";
import TailwindRuntimeModule from "../tailwind-runtime";
import { DEFAULT_SHARE_ORIGIN, PublicShareApi } from "./api";
import { PublicShareService, type ShareEntity, type ShareSnapshotContext } from "./service";
import { PublicShareStore, type SecretCipher } from "./store";
import { saveShareContent } from "./content";

/** 环境变量只用于本地 Worker 联调，正式包固定使用公开服务地址。 */
export const SHARE_ORIGIN = (
  (!app.isPackaged && process.env.TAU_SHARE_API) ||
  DEFAULT_SHARE_ORIGIN
).replace(/\/+$/, "");

function cipher(): SecretCipher {
  if (
    !safeStorage.isEncryptionAvailable() ||
    (process.platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text")
  )
    throw new Error("系统安全存储不可用，无法保存分享设备凭据");
  return {
    encrypt: value => safeStorage.encryptString(value),
    decrypt: value => safeStorage.decryptString(value),
  };
}

function plainText(nodes: unknown, limit: number): string {
  const parts: string[] = [];
  const visit = (value: unknown) => {
    if (parts.join("").length >= limit || !value || typeof value !== "object") return;
    if (Array.isArray(value)) return value.forEach(visit);
    const node = value as { text?: unknown; children?: unknown };
    if (typeof node.text === "string") parts.push(node.text);
    if (Array.isArray(node.children)) node.children.forEach(visit);
  };
  visit(nodes);
  return parts.join("").replace(/\s+/g, " ").trim().slice(0, limit);
}

export function loadShareEntity(
  db: Database.Database,
  target: PublicShareTarget
): ShareEntity | null {
  if (!Number.isSafeInteger(target.id) || target.id <= 0) return null;
  if (target.kind === "card") {
    const card = CardTable.getCardById(db, target.id);
    if (!card) return null;
    return {
      kind: "card",
      id: card.id,
      contentId: card.contentId,
      title: card.aiTitle?.trim() || plainText(card.content, 40) || `#${card.id}`,
      snapshotTitle: "",
      contentType: "card",
      content: card.content ?? [],
      updatedAt: card.update_time,
    };
  }
  if (target.kind === "article") {
    let article;
    try {
      article = ArticleTable.getArticleById(db, target.id);
    } catch {
      return null;
    }
    if (!article?.id) return null;
    const realTitle = article.title?.trim() ?? "";
    return {
      kind: "article",
      id: article.id,
      contentId: article.contentId,
      title: realTitle || plainText(article.content, 40) || `#${article.id}`,
      snapshotTitle: realTitle,
      contentType: "article",
      content: article.content ?? [],
      updatedAt: article.update_time,
    };
  }
  if (target.kind === "project-item") {
    const [item] = ProjectTable.getProjectItemsByIds(db, [target.id]);
    if (!item || item.projectItemType !== EProjectItemType.Document) return null;
    const realTitle = item.title?.trim() ?? "";
    return {
      kind: "project-item",
      id: item.id,
      contentId: item.contentId,
      title: realTitle || plainText(item.content, 40) || `#${item.id}`,
      snapshotTitle: realTitle,
      contentType: "doc",
      content: item.content ?? [],
      updatedAt: Math.max(item.updateTime, item.contentUpdateTime ?? 0),
    };
  }
  return null;
}

const pluginsRoot = () => join(PathUtil.getAppDir(), "plugins");

async function snapshotContext(
  library: { db: Database.Database },
  entity: ShareEntity,
  editorContext: unknown
): Promise<ShareSnapshotContext> {
  const { db } = library;
  // 站内链接与项目卡片列表不带出未分享的其他文档：目标一律视为未发布。
  const resolve = createPublishContentResolver(
    {
      getProjectItemsByIds: ids => ProjectTable.getProjectItemsByIds(db, ids),
      resolveProjectItemId: reference =>
        reference.kind === "project-item" ? ContentIdentityTable.resolve(db, reference) : null,
    },
    () => undefined
  );
  const published = editorContext
    ? await readPublishPlugins(pluginsRoot(), editorContext as PluginRenderContext)
    : undefined;
  const ids = published?.plugins.map(plugin => plugin.artifact.manifest.id) ?? [];
  const sources = ids.length
    ? await new PluginUpdates(pluginsRoot(), app.getVersion()).sources(ids)
    : {};
  return {
    content: resolve(entity.content as Descendant[]),
    declarations: PluginElementResourcesTable.catalog(db),
    resourceContext: resourceContextForLocation(libraryRegistry.location(basename(db.name))),
    builtinTypes: published?.builtinTypes ?? [],
    plugins: (published?.plugins ?? []).map(plugin => {
      const source = sources[plugin.artifact.manifest.id];
      const center =
        source?.kind === "center" &&
        source.pluginId === plugin.artifact.manifest.id &&
        source.version === plugin.artifact.manifest.version;
      return { plugin, source: center ? ("center" as const) : ("custom" as const) };
    }),
    compileStyles: async sources => {
      const parts: string[] = [];
      for (const source of sources) {
        try {
          const css = await TailwindRuntimeModule.compileTailwindCss(source.code, source.extension);
          if (css) parts.push(css);
        } catch (error) {
          throw new Error("正文动态样式编译失败，请修复后重新分享", { cause: error });
        }
      }
      return parts.join("\n");
    },
  };
}

function broadcast(channel: string, payload: unknown) {
  for (const window of BrowserWindow.getAllWindows())
    if (!window.isDestroyed()) window.webContents.send(channel, payload);
}

let service: PublicShareService | undefined;

export function createPublicShareService() {
  const originKey = createHash("sha256").update(SHARE_ORIGIN).digest("hex").slice(0, 16);
  const root =
    SHARE_ORIGIN === DEFAULT_SHARE_ORIGIN
      ? path.join(app.getPath("userData"), "public-share")
      : path.join(app.getPath("userData"), "public-share", "dev", originKey);
  return new PublicShareService({
    store: new PublicShareStore(root, SHARE_ORIGIN, cipher),
    api: new PublicShareApi(SHARE_ORIGIN, (input, init) => net.fetch(input, init)),
    deviceName: () =>
      hostname()
        .replace(/\.local$/i, "")
        .trim(),
    loadEntity: loadShareEntity,
    saveContent: async (library, contentId) => {
      const session = contentSession(library.db, contentId);
      if (!session) return;
      const runtime =
        session.info.mode === "local"
          ? getLocalContentRuntime(library.name)
          : (await collaboration.forLibrary(library.name)).content;
      await saveShareContent(library.db, session, runtime);
    },
    snapshotContext,
    changed: sourceId => broadcast("public-share:changed", { sourceId }),
  });
}

const library = () => databaseForLibraryRequest();

const handle = (channel: string, handler: Parameters<typeof ipcMain.handle>[1]) =>
  ipcMain.handle(channel, libraryRequestHandler(handler));

const publicShareModule: Module = {
  name: "public-share",
  async init() {
    const shares = (service ??= createPublicShareService());
    handle("public-share:overview", (_event, viewSourceId?: string) =>
      shares.overview(library(), typeof viewSourceId === "string" ? viewSourceId : undefined)
    );
    handle(
      "public-share:content-status",
      (_event, target: PublicShareTarget, editorContext: PluginRenderContext | null) =>
        shares.contentStatus(library(), target, editorContext ?? null)
    );
    handle("public-share:link", () => shares.link(library()));
    handle("public-share:pairing:start", () => shares.startPairing(library()));
    handle("public-share:pairing:status", (_event, pairingId: string) =>
      shares.pairingStatus(library(), pairingId)
    );
    handle("public-share:pairing:cancel", () => shares.cancelPairing(library()));
    handle("public-share:pairing:pending", (_event, spaceId: string) =>
      shares.pendingPairings(spaceId)
    );
    handle(
      "public-share:pairing:decide",
      (_event, spaceId: string, pairingId: string, approve: boolean, code: string) =>
        shares.decidePairing(spaceId, pairingId, approve === true, String(code ?? ""))
    );
    handle("public-share:devices", (_event, spaceId: string) => shares.devices(spaceId));
    handle("public-share:devices:revoke", (_event, spaceId: string, deviceId: string) =>
      shares.revokeDevice(spaceId, deviceId)
    );
    handle("public-share:merge", (_event, sourceSpaceId: string) =>
      shares.merge(library(), sourceSpaceId)
    );
    handle(
      "public-share:cancel",
      (_event, viewSourceId: string, shareId: string, observedRevision: number) =>
        shares.cancelShare(library(), viewSourceId, shareId, observedRevision)
    );
    handle(
      "public-share:review",
      (_event, target: PublicShareTarget, editorContext: PluginRenderContext) =>
        shares.review(library(), target, editorContext)
    );
    handle("public-share:check", (_event, reviewId: string, decisions: PublicShareDecisions) =>
      shares.check(reviewId, {
        uploadPlugins: Array.isArray(decisions?.uploadPlugins)
          ? decisions.uploadPlugins.map(String)
          : [],
        forceCustom: Array.isArray(decisions?.forceCustom) ? decisions.forceCustom.map(String) : [],
        acceptOmissions: decisions?.acceptOmissions === true,
      })
    );
    handle("public-share:discard", (_event, checkId: string) => shares.discard(checkId));
    handle("public-share:publish", (event, checkId: string) =>
      shares.publish(checkId, progress => {
        if (!event.sender.isDestroyed()) event.sender.send("public-share:progress", progress);
      })
    );
    handle("public-share:stop", (_event, checkId: string) => shares.stop(checkId));
    handle("public-share:stop-stale", (_event, publishId: string) => shares.stopStale(publishId));
    handle("public-share:operation", (_event, operationId: string) =>
      shares.operation(library(), operationId)
    );
  },
};

export default publicShareModule;

import { importTranslator } from "@/features/transfer/i18n-import";
/**
 * 批量导入的宿主接线：扫描 / 执行用到的真实命令、导入记录落账与整批撤销。
 * 写入限定在开始时的数据库，中途切库即中止（已写入部分照常记账，可撤销）。
 */

import { v4 as uuid } from "uuid";
import { replaceContent } from "@/commands/content";
import { bindDatabaseCommands, getDatabaseConnection } from "./command-context";
import { getProjectItemById } from "@/commands/project";
import { defaultProjectItemEventBus } from "@/utils/event-bus/project-item-event-bus";
import type {
  ImportObjectReceipt,
  ImportDocumentReceipt,
  ImportCreateRequest,
} from "@/commands/contracts/content-import";
import { invoke } from "@/electron";
import { mimeTypeOf } from "@/utils/content-transfer/assets";
import { mapAssetUrls } from "@/utils/content-transfer/assets";
import { uploadResource } from "@/hooks/useUploadResource";
import { queryClient } from "@/queryClient";
import useSettingStore, { EImageBed } from "@/stores/useSettingStore";
import { useImportHistoryStore, type ImportRecord } from "@/stores/useImportHistoryStore";
import {
  runImport,
  type ImportHooks,
  type ImportOptions,
  type ImportPlan,
  type ImportResult,
} from "@tau/content-import";
import { openTransferSource, asImportSource } from "@/utils/content-transfer/source";
import { scanRegisteredImport } from "./import-scan";
import type { OnlineImportRequest } from "../../shared/content-import-online";

const activeDatabase = () => useSettingStore.getState().setting.database.active;

export const scanImport = async (
  path: string | readonly string[] | OnlineImportRequest,
  onProgress?: (done: number, total: number) => void,
  signal?: AbortSignal,
  dialect?: string
): Promise<ImportPlan> => {
  const source = await openTransferSource(path, signal);
  const abort = () => {
    void source.close().catch(console.error);
  };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    signal?.throwIfAborted();
    return await scanRegisteredImport(
      source,
      asImportSource(source),
      signal ?? new AbortController().signal,
      onProgress,
      dialect
    );
  } catch (error) {
    await source.close();
    throw error;
  } finally {
    signal?.removeEventListener("abort", abort);
  }
};

const refreshLists = () => {
  for (const key of ["cards", "articles", "projects", "databases"]) {
    void queryClient.invalidateQueries({ queryKey: [key] });
  }
};

/** 执行导入并记账；返回结果与记录 id（没有写入任何内容时不记账） */
export const executeImport = async (
  plan: ImportPlan,
  options: ImportOptions,
  hooks: Omit<ImportHooks, "beforeWrite"> = {}
): Promise<{
  result: ImportResult;
  recordId?: string;
  /** 最近一次记账的摘要；本机存储失败时本窗口仍凭它撤销 */
  record?: ImportRecord;
  historySaved: boolean;
}> => {
  const database = activeDatabase();
  const connection = getDatabaseConnection(database);
  if (!connection) throw new Error("资料库连接尚未就绪");
  // Cancellation stops between writes; a committed reply must still reach the ledger summary.
  const command = bindDatabaseCommands({ invoke, replaceContent }, connection);
  const sourceId = await command.invoke<string>("content-import:identity");
  let receiptCount = 0;
  const recordId = uuid();
  const startedAt = Date.now();
  await command.invoke("content-import:history-begin", recordId);
  let rememberedAt = 0;
  let historySaveFailed = false;
  let latest: ImportRecord | undefined;
  const remember = (result: Readonly<ImportResult>, final = false) => {
    if (!receiptCount || (!final && performance.now() - rememberedAt < 500)) return;
    rememberedAt = performance.now();
    latest = {
      id: recordId,
      database,
      sourceId,
      runId: recordId,
      at: startedAt,
      sourceName: plan.source.name,
      sourcePath: plan.source.rootPath,
      target: result.target,
      importerId: plan.dialect,
      existingProjectId: options.projectId,
      projectId: result.projectId,
      projectTitle: options.projectTitle,
      entityIds: [],
      databaseIds: [...result.databaseIds],
      docCount: result.docCount,
      assetCount: result.assetCount,
      linkCount: result.linkCount,
      warnings: [...result.warnings],
      issues: [...result.issues],
      stopped: result.stopped,
    };
    try {
      useImportHistoryStore.getState().add(latest);
    } catch (error) {
      if (!historySaveFailed) console.warn("[transfer] 内容已提交，导入记录摘要保存失败", error);
      historySaveFailed = true;
    }
  };
  const create = async (input: ImportCreateRequest) => {
    const prepared = await (
      await import("./editorKit")
    ).prepareNewContent(input.content, input.contracts);
    hooks.signal?.throwIfAborted();
    const receipt = await command.invoke<ImportDocumentReceipt>("content-import:create", {
      ...input,
      ...prepared,
      runId: recordId,
    });
    receiptCount++;
    return receipt;
  };
  const result = await runImport(
    plan,
    options,
    {
      mapAssets: (content, mapper, contracts) =>
        mapAssetUrls(content, mapper, { uploaded: true, contracts }),
      upload: async (asset, signal) => {
        const { imageBed } = useSettingStore.getState().setting;
        if (imageBed.active === EImageBed.Local) {
          return invoke<string>(
            "import:copy",
            plan.source.session,
            asset.location,
            asset.fileName,
            imageBed.enableCompression && /\.(jpe?g|png)$/i.test(asset.fileName),
            asset.version
          );
        }
        const bytes = await invoke<Uint8Array<ArrayBuffer>>(
          "import:bytes",
          plan.source.session,
          asset.location,
          asset.version
        );
        return uploadResource(
          new File([bytes], asset.fileName, { type: mimeTypeOf(asset.fileName) }),
          signal
        );
      },
      createProject: async title => {
        const receipt = await command.invoke<ImportObjectReceipt>(
          "content-import:create-project",
          title,
          recordId
        );
        receiptCount++;
        return receipt.id;
      },
      addProjectItem: input => create({ ...input, target: "project", tags: [] }),
      createArticle: input => create({ ...input, target: "article" }),
      createCard: input => create({ ...input, target: "card", title: "" }),
      replaceContent: (contentId, nodes, revision) =>
        command.replaceContent(contentId, { nodes }, revision),
      createDatabaseStream: async (input, signal) => {
        const stage = await command.invoke<string>("content-import:table-open", {
          title: input.title,
          headers: input.headers,
        });
        try {
          for await (const rows of input.pages) {
            signal?.throwIfAborted();
            await command.invoke("content-import:table-rows", stage, rows);
          }
          const receipt = await command.invoke<ImportObjectReceipt>(
            "content-import:table-finish",
            stage,
            recordId
          );
          receiptCount++;
          return receipt.id;
        } finally {
          await bindDatabaseCommands({ invoke }, connection)
            .invoke("content-import:table-close", stage)
            .catch(error => console.warn("[transfer] 清理表格导入会话失败", error));
        }
      },
    },
    {
      ...hooks,
      beforeWrite() {
        if (
          activeDatabase() !== database ||
          getDatabaseConnection(database)?.connectionId !== connection.connectionId
        )
          throw new Error("资料库连接已变化，导入已停止");
      },
      async onCommit(result) {
        remember(result);
        await hooks.onCommit?.(result);
      },
    }
  );
  remember(result, true);
  refreshLists();
  if (options.parentItemId !== undefined) {
    try {
      const parent = await bindDatabaseCommands(
        { getProjectItemById },
        connection
      ).getProjectItemById(options.parentItemId);
      if (parent)
        defaultProjectItemEventBus
          .createEditor()
          .publishProjectItemEvent("project-item:updated", parent);
    } catch (error) {
      console.warn("[transfer] 导入已提交，项目列表刷新失败", error);
    }
  }
  return {
    result,
    recordId: receiptCount ? recordId : undefined,
    record: receiptCount ? latest : undefined,
    historySaved: !historySaveFailed,
  };
};

export interface UndoImportResult {
  removed: number;
  remaining: number;
  /** 首个失败原因；remaining 为 0 时缺省 */
  error?: string;
}

/**
 * 整批撤销：删除本次导入建出的项目（连同文档树）/ 文章 / 卡片，以及 CSV 建出的数据库。
 * 导入后改过的内容一并删除；已上传的资源文件保留。已被删除的条目跳过。
 * 逐项进行：有失败项时保留记录与回执，返回剩余数供再次撤销；无法开始时抛错。
 */
export const undoImport = async (
  record: ImportRecord,
  onProgress?: (done: number, total: number) => void
): Promise<UndoImportResult> => {
  if (record.database !== activeDatabase())
    throw new Error(importTranslator.t("undo.wrongDatabase"));
  if (!record.runId || !record.sourceId) throw new Error(importTranslator.t("undo.legacy"));
  const connection = getDatabaseConnection(record.database);
  if (!connection) throw new Error("资料库连接尚未就绪");
  const command = bindDatabaseCommands({ invoke }, connection);
  const sourceId = await command.invoke<string>("content-import:identity");
  if (sourceId !== record.sourceId) throw new Error(importTranslator.t("undo.otherLibrary"));
  const total = await command.invoke<number>("content-import:history-count", record.runId);
  let after = 0,
    done = 0,
    removed = 0;
  let firstError: string | undefined;
  onProgress?.(0, total);
  for (;;) {
    const entries = await command.invoke<{ id: number; receipt: ImportObjectReceipt }[]>(
      "content-import:history-page",
      record.runId,
      after
    );
    if (!entries.length) break;
    for (const entry of entries) {
      after = entry.id;
      try {
        if (
          activeDatabase() !== record.database ||
          getDatabaseConnection(record.database)?.connectionId !== connection.connectionId
        )
          throw new Error(importTranslator.t("undo.connectionChanged"));
        await command.invoke("content-import:history-undo", record.runId, entry);
        removed++;
      } catch (error) {
        console.warn(
          "[transfer] 撤销导入对象失败",
          { kind: entry.receipt.kind, id: entry.receipt.id },
          error
        );
        firstError ??= error instanceof Error ? error.message : String(error);
      }
      onProgress?.(++done, total);
    }
  }
  const remaining = await command.invoke<number>("content-import:history-count", record.runId);
  refreshLists();
  try {
    if (remaining) useImportHistoryStore.getState().update(record.id, { undoRemaining: remaining });
    else useImportHistoryStore.getState().remove(record.id);
  } catch (error) {
    console.warn("[transfer] 撤销已执行，更新本机记录摘要失败", error);
  }
  return remaining ? { removed, remaining, error: firstError } : { removed, remaining: 0 };
};

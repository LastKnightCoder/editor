import type { NativeImporter } from "../types";
import type { ImportDiagnostic } from "@tau/content-import";
import { AppleNotesStore, appleSourceTime } from "./store";
import { decodeAppleNote } from "./protobuf";
import { convertAppleNoteBody, appleNoteTitle } from "./convert-body";
import { AppleNoteAssets } from "./assets";

const text = (value: unknown) => (typeof value === "string" ? value : "");
const flag = (value: unknown) => value === 1 || value === 1n;

export default {
  id: "apple-notes",
  async run(context) {
    for (const input of context.inputs) {
      let store: AppleNotesStore | undefined;
      try {
        store = new AppleNotesStore(
          input.disk,
          context.outputDirectory,
          input.path,
          context.checkpoint
        );
        let done = 0;
        for (const row of store.notes()) {
          context.checkpoint();
          const sourceId = store.sourceId(String(row.Z_PK));
          try {
            if (flag(row.FIELD_LIMIT)) throw new Error("Apple Notes 笔记字段超过 64 KiB 预算");
            const folder = store.folder(row.ZFOLDER),
              reason = flag(row.ZISPASSWORDPROTECTED)
                ? "已跳过密码保护的笔记，请在 Apple Notes 中解锁后重新备份"
                : flag(row.ZMARKEDFORDELETION)
                  ? "已跳过删除的笔记"
                  : folder.skip
                    ? `已跳过${folder.skip}中的笔记`
                    : undefined;
            if (reason) {
              await context.emit({
                kind: "diagnostic",
                sourceId,
                code: "apple-note-skipped",
                skipped: true,
                severity: "warning",
                message: reason,
              });
              continue;
            }
            if (!(row.DATA instanceof Uint8Array))
              throw new Error(
                Number(row.DATA_SIZE) > 16 * 1024 * 1024
                  ? "压缩正文超过单篇预算"
                  : "笔记正文尚未下载或未包含在备份中"
              );
            const body = decodeAppleNote(row.DATA),
              diagnostics: ImportDiagnostic[] = [],
              warnings = new Set<string>();
            const warn = (code: string, message: string) => {
              if (!warnings.has(code))
                diagnostics.push({ sourceId, code, message, severity: "warning" });
              warnings.add(code);
            };
            const assets = new AppleNoteAssets(
              store,
              row,
              input.path,
              context,
              warn,
              context.inputs.length === 1
            );
            const converted = await convertAppleNoteBody(body, assets.bodyContext());
            const parent = context.inputs.length > 1 ? input.path.split("/").slice(0, -1) : [];
            await context.emit({
              kind: "document",
              sourceId,
              title: appleNoteTitle(body, text(row.ZTITLE1)),
              folder: [...parent, ...folder.path],
              tags: converted.tags,
              body: { nodes: converted.content },
              resources: [...assets.resources.values()],
              diagnostics,
              metadata: {
                createdAt: appleSourceTime(
                  row.ZCREATIONDATE3,
                  row.ZCREATIONDATE2,
                  row.ZCREATIONDATE1
                ),
                updatedAt: appleSourceTime(row.ZMODIFICATIONDATE1),
                properties: {
                  noteId: String(row.Z_PK),
                  identifier: text(row.ZIDENTIFIER) || null,
                  storedTitle: text(row.ZTITLE1),
                  folderId: row.ZFOLDER === null ? null : String(row.ZFOLDER),
                  pinned: flag(row.ZISPINNED),
                },
              },
            });
          } catch (error) {
            context.checkpoint();
            await context.emit({
              kind: "diagnostic",
              sourceId,
              code: "apple-note-invalid",
              severity: "error",
              message: error instanceof Error ? error.message : "无法读取 Apple Notes 笔记",
            });
          } finally {
            context.progress(++done, 0);
          }
        }
      } catch (error) {
        context.checkpoint();
        await context.emit({
          kind: "diagnostic",
          sourceId: input.path,
          code: "apple-store-invalid",
          severity: "error",
          message: error instanceof Error ? error.message : "无法读取 Apple Notes 备份",
        });
      } finally {
        await store?.close();
      }
    }
  },
} satisfies NativeImporter;

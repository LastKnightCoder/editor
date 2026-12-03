/**
 * 公式列示意：对应 packages/database 的 FormulaBuilder（快捷模板、单框语法高亮输入、两栏字段/函数参考与纯纸底实时预览）。
 */
import { useState } from "react";
import { Tag, cn, type TagColor } from "@tau/ui";

interface Book {
  title: string;
  status: "想读" | "在读" | "读完";
  due: string;
  daysLeft: number;
  read: number;
  pages: number;
}

const ROWS: Book[] = [
  { title: "深度工作", status: "读完", due: "2026-12-01", daysLeft: -2, read: 288, pages: 288 },
  { title: "原子习惯", status: "在读", due: "2026-12-05", daysLeft: 2, read: 140, pages: 336 },
  { title: "思考，快与慢", status: "在读", due: "2026-12-09", daysLeft: 6, read: 96, pages: 424 },
  { title: "学习之道", status: "想读", due: "2026-12-15", daysLeft: 12, read: 0, pages: 256 },
];

interface Preset {
  id: string;
  label: string;
  code: string;
  signature: string;
  outputLabel: string;
  resultLabel: string;
  fnName: string;
  fnDesc: string;
  renderValue: (row: Book) => { text: string; color?: TagColor };
}

const PRESETS: Preset[] = [
  {
    id: "daysLeft",
    label: "剩余天数",
    code: 'dateDiff(today(), [截止日期], "day")',
    signature: "dateDiff(开始日期, 结束日期, 单位)",
    outputLabel: "数字",
    resultLabel: "剩余天数",
    fnName: "dateDiff",
    fnDesc: "计算两个日期相差的天、周、月、年或小时数（结束减开始；负值表示已过）。",
    renderValue: row => ({ text: String(row.daysLeft) }),
  },
  {
    id: "overdue",
    label: "逾期状态",
    code: 'if(dateDiff(today(), [截止日期], "day") < 0, "已逾期", "进行中")',
    signature: "if(条件, 满足时结果, 否则结果)",
    outputLabel: "文本",
    resultLabel: "状态判定",
    fnName: "if",
    fnDesc: "按条件返回两种结果之一，两个分支的结果类型需保持一致。",
    renderValue: row =>
      row.daysLeft < 0 ? { text: "已逾期", color: "orange" } : { text: "进行中", color: "blue" },
  },
  {
    id: "progress",
    label: "阅读进度 %",
    code: "round([已读页数] / [页数] * 100, 1)",
    signature: "round(数字, 小数位)",
    outputLabel: "数字",
    resultLabel: "进度 %",
    fnName: "round",
    fnDesc: "按指定小数位四舍五入，不填小数位时默认取整。",
    renderValue: row => ({ text: `${((row.read / row.pages) * 100).toFixed(1)}` }),
  },
  {
    id: "summary",
    label: "书名 · 状态",
    code: 'concat([书名], " · ", [状态])',
    signature: "concat(片段1, 片段2, ...)",
    outputLabel: "文本",
    resultLabel: "摘要",
    fnName: "concat",
    fnDesc: "把多段文字、数字或列值按顺序拼接成一段文本。",
    renderValue: row => ({ text: `${row.title} · ${row.status}` }),
  },
];

function renderHighlighted(code: string) {
  const parts = code.split(/(\[[^\]]+\]|"[^"]*"|\b(?:dateDiff|today|if|round|concat)\b|\b\d+\b)/g);
  return parts.map((part, idx) => {
    if (!part) return null;
    if (part.startsWith("[") && part.endsWith("]")) {
      return (
        <span key={idx} className="bg-accent-soft text-accent-text rounded px-1 font-medium">
          {part}
        </span>
      );
    }
    if (part.startsWith('"')) {
      return (
        <span key={idx} className="text-tag-1">
          {part}
        </span>
      );
    }
    if (/^(dateDiff|today|if|round|concat)$/.test(part)) {
      return (
        <span key={idx} className="text-tag-2 font-medium">
          {part}
        </span>
      );
    }
    if (/^\d+$/.test(part)) {
      return (
        <span key={idx} className="text-tag-3">
          {part}
        </span>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

export default function FormulaDemo() {
  const [presetId, setPresetId] = useState<string>("daysLeft");
  const active = PRESETS.find(item => item.id === presetId) ?? PRESETS[0];

  return (
    <div className="bg-surface text-ink-1 space-y-3 p-4">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-ink-3 mr-0.5 text-[11.5px]">常用模板</span>
        {PRESETS.map(item => (
          <button
            key={item.id}
            type="button"
            onClick={() => setPresetId(item.id)}
            className={cn(
              "h-6 cursor-pointer rounded-full border px-2.5 text-[11.5px] transition-colors",
              item.id === active.id
                ? "border-accent bg-accent-soft text-accent-text font-medium"
                : "border-line-1 bg-surface text-ink-2 hover:bg-hover hover:text-ink-1"
            )}
          >
            {item.label}
          </button>
        ))}
        <span className="text-ink-3 ml-auto text-[11.5px]">输出：{active.outputLabel}</span>
      </div>

      <div className="border-line-1 bg-surface rounded-tau-md overflow-hidden border">
        <div className="min-h-[68px] px-3.5 py-2.5 font-mono text-[13px] leading-[1.7] whitespace-pre-wrap">
          {renderHighlighted(active.code)}
        </div>
        <div className="border-line-2 bg-surface text-ink-3 flex items-center justify-between gap-2 border-t px-3.5 py-1.5 text-[11.5px]">
          <span className="text-ink-2 font-mono">{active.signature}</span>
          <span>⌘Enter 保存</span>
        </div>
      </div>

      <div className="border-line-1 bg-surface rounded-tau-md grid grid-cols-1 overflow-hidden border sm:grid-cols-[200px_1fr]">
        <div className="border-line-1 border-b p-2 sm:border-r sm:border-b-0">
          <div className="text-ink-3 px-2 py-1 text-[11px]">常用函数（点击切换）</div>
          <div className="space-y-0.5">
            {PRESETS.map(item => (
              <button
                key={item.id}
                type="button"
                onClick={() => setPresetId(item.id)}
                className={cn(
                  "flex h-7 w-full cursor-pointer items-center justify-between rounded-[6px] px-2 text-left text-[12px] transition-colors",
                  item.id === active.id
                    ? "bg-hover text-accent-text font-medium"
                    : "text-ink-1 hover:bg-hover"
                )}
              >
                <span className="font-mono">{item.fnName}()</span>
                <span className="text-ink-3 text-[10.5px]">{item.outputLabel}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="space-y-2 px-3.5 py-3">
          <div className="flex items-center gap-2">
            <span className="font-mono text-[13.5px] font-semibold">{active.fnName}</span>
            <span className="bg-hover text-ink-2 rounded-full px-2 py-0.5 text-[11px]">
              返回：{active.outputLabel}
            </span>
          </div>
          <p className="text-ink-2 text-[12px] leading-relaxed">{active.fnDesc}</p>
          <div className="border-line-2 rounded-[6px] border px-2.5 py-1.5 font-mono text-[11.5px]">
            {active.code}
          </div>
        </div>
      </div>

      <div className="pt-1">
        <div className="text-ink-3 mb-2 flex items-center justify-between text-[11.5px]">
          <span>实时预览（前 4 行数据）</span>
          <span className="font-mono">基准今天：2026-12-03</span>
        </div>
        <table className="w-full border-collapse text-[12.5px]">
          <thead>
            <tr className="border-line-2 text-ink-3 border-b text-[11.5px]">
              <th className="py-1.5 text-left font-normal">书名</th>
              <th className="py-1.5 text-left font-normal">截止日期</th>
              <th className="py-1.5 text-right font-normal">已读 / 页数</th>
              <th className="py-1.5 text-right font-normal">{active.resultLabel}</th>
            </tr>
          </thead>
          <tbody>
            {ROWS.map(row => {
              const rendered = active.renderValue(row);
              return (
                <tr key={row.title} className="border-line-2 border-b last:border-b-0">
                  <td className="py-1.5 font-medium">{row.title}</td>
                  <td className="text-ink-2 py-1.5 font-mono text-[12px]">{row.due}</td>
                  <td className="text-ink-2 py-1.5 text-right font-mono text-[12px]">
                    {row.read} / {row.pages}
                  </td>
                  <td className="py-1.5 text-right font-mono font-semibold">
                    {rendered.color ? (
                      <Tag color={rendered.color}>{rendered.text}</Tag>
                    ) : (
                      rendered.text
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

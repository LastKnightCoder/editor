/* 白板视频抽屉样板间：画布上播视频，右侧抽屉用视频笔记页的窄版排布 */
import { sidebar, titlebar } from "../chat/shared.js?v=3";
import {
  mount,
  head,
  toggle,
  transcriptList,
  notesHead,
  noteDoc,
  chatCol,
  frameSvg,
  fmt,
  VIDEO,
} from "./vn.js?v=1";

const STATES = [
  ["new", "改后 · 边看边记"],
  ["sel", "改后 · 划句摘录"],
  ["chat", "改后 · 展开对话"],
  ["old", "现在 · 三个标签"],
];

const canvas = () => `
  <div class="wb-canvas">
    <div class="wb-video">
      <span class="tag">视频 · ${VIDEO.title}</span>
      ${frameSvg()}
      <div class="bar"><i data-lucide="pause" style="width:13px"></i>${fmt(VIDEO.now)}<i class="line"></i>${fmt(VIDEO.dur)}</div>
    </div>
    <div class="wb-sticky">输出层的期望怎么传回上一层？</div>
    <div class="wb-sticky b">链式法则 = 把三条路的敏感度乘起来</div>
    <div class="wb-tools">
      ${["mouse-pointer-2", "hand", "square", "type", "sticky-note", "pen-line", "image", "clapperboard"].map(ic => `<button class="ib"><i data-lucide="${ic}"></i></button>`).join("")}
    </div>
  </div>`;

const close = `<button class="ib x" title="关闭"><i data-lucide="x"></i></button>`;

function drawerNew(s) {
  const chat = s === "chat";
  return `
  <div class="dw">
    ${close}
    ${head({ right: toggle("message-circle", chat ? "收起对话" : "展开对话", chat, "⌘J") })}
    <div class="dw-top">
      <div class="vn-sec" style="padding-left:20px"><b>转录</b><span>· 14 段</span><span class="sp"></span>
        <button class="ib" title="在转录中查找"><i data-lucide="search"></i></button><button class="ib on" title="跟随播放滚动"><i data-lucide="locate-fixed"></i></button></div>
      <div class="vn-scroll">${transcriptList({ sel: s === "sel" ? 9 : -1 })}</div>
    </div>
    <div class="dw-bot vn-notes">
      ${notesHead({ compact: true })}
      <div class="vn-scroll">${noteDoc()}</div>
    </div>
    ${chat ? `<div class="dw-chat">${chatCol()}</div>` : ""}
  </div>`;
}

function drawerOld() {
  return `
  <div class="dw">
    ${close}
    <div class="dw-tabs"><button class="on">转录</button><button>对话</button><button>笔记</button></div>
    <div class="old-note">一次只看一个标签；摘到笔记后要切到「笔记」才看得到</div>
    <div class="vn-scroll">${transcriptList()}</div>
  </div>`;
}

const crumb = `<span>白板</span><i data-lucide="chevron-right" style="width:13px;color:var(--ink-3)"></i><b>深度学习入门 · 课堂板书</b>`;

mount("whiteboard-drawer.html", STATES, s => {
  const sb = sidebar().replace(
    '<div class="sb-item " title="白板">',
    '<div class="sb-item on" title="白板">'
  );
  return `
    ${sb}
    <div class="col">
      ${titlebar(crumb)}
      <div class="main"><section class="paper" style="flex:1;padding:0;overflow:hidden">
        <div class="wb">${canvas()}${s === "old" ? drawerOld() : drawerNew(s)}</div>
      </section></div>
    </div>`;
});

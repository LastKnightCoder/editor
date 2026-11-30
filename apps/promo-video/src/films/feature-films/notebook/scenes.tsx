/**
 * Notebook 宣传版的画面：每一章读回放时间轴决定此刻界面的状态。
 * 目录里的资料、产物跨章节延续：落行、处理状态都按各章回放里记下的时刻（全片帧号）算，换章时画面不跳。
 */
import type { ReactNode } from "react";
import { AppWindow } from "../../../app-kit/AppWindow";
import { CreateNotebookDialog, NotebookListPage } from "../../../app-kit/pages/NotebookListPage";
import { NotebookWorkspace } from "../../../app-kit/pages/NotebookPage";
import { AddResourceDialog, NotePickerDialog, type AddResourceState } from "../../../app-kit/parts/AddResourceDialog";
import { GenerateDialog } from "../../../app-kit/parts/GenerateDialog";
import { MindmapView, NoteView, ResourceReader, TaskProgress } from "../../../app-kit/parts/NotebookStage";
import { PodcastEpisode, type PodcastJob } from "../../../app-kit/parts/PodcastEpisode";
import { PptView } from "../../../app-kit/parts/PptDeck";
import type { TreeOutput, TreeResource } from "../../../app-kit/parts/NotebookTree";
import { QuizDialog, type QuizAnswering } from "../../../app-kit/parts/QuizDialog";
import { VideoNoteChat, type ChatTurn } from "../../../app-kit/parts/VideoNoteChat";
import { WindowLayer } from "../../../app-kit/parts/WindowLayer";
import { ASK, ASK_PPT, FLOW_TEXT, HIGHLIGHTS, MINDMAP, NB, PODCAST, PPT, PPT_EDIT, QUIZ, type SourceStatus } from "../../../mock/notebook";
import { FEATURE_WINDOW } from "../../../mock/videonote";
import { dragEase } from "../../../kit/Cursor";
import { ease, progress } from "../../../brand/motion";
import type { Scene, SceneTools } from "../shared/FeatureFrame";
import { mark, NEVER, PACE, ramp, span, type Replay } from "../shared/run.ts";
import { FPS, type Timeline } from "../shared/timeline.ts";
import { NB_BEATS } from "./script.ts";

const { beatsSince } = NB_BEATS;

const EMPTY_REPLAY: Replay = { start: 0, end: 0, captions: [], keys: [], clicks: [], drags: [], stops: [], typings: [], marks: {}, sfx: [], spots: [] };
const SOURCES = Object.values(NB.sources);
const SOURCE_TITLES = SOURCES.map(source => source.title);
const HIGHLIGHT_SECTIONS = HIGHLIGHTS.sections.map(section => ({ heading: section.heading, items: section.points }));

/** 一份资料的处理过程：[状态, 持续帧数]，走完是「已完成」 */
type Phases = [SourceStatus, number][];
function statusAt(frame: number, from: number, phases: Phases): SourceStatus {
  let t = from;
  for (const [status, length] of phases) {
    if (frame < t + length) return status;
    t += length;
  }
  return "completed";
}

/** 阅读区里一段内容：从 at 帧起换上 */
type StageCut = { at: number; node: () => ReactNode };
const STAGE_FADE = 22;
/** 弹窗淡入、淡出的帧数 */
const DIALOG_IN = 16;
const DIALOG_OUT = 14;
/** 阅读区换内容时交叉淡化：新内容上浮淡入，盖住还在的旧内容 */
function stageAt(frame: number, cuts: StageCut[]): ReactNode {
  const shown = cuts.filter(cut => cut.at <= frame);
  const current = shown[shown.length - 1];
  if (!current) return undefined;
  const previous = shown[shown.length - 2];
  const t = progress(frame, current.at, STAGE_FADE, ease.out);
  if (!previous || t >= 1) return current.node();
  return (
    <div className="relative h-full min-h-0">
      <div className="absolute inset-0 flex flex-col">{previous.node()}</div>
      <div className="bg-surface absolute inset-0 flex flex-col" style={{ opacity: t, transform: `translateY(${(1 - t) * 10}px)` }}>
        {current.node()}
      </div>
    </div>
  );
}

function Window({ tools, crumb, overlay, children }: { tools: SceneTools; crumb?: ReactNode; overlay?: ReactNode; children: ReactNode }) {
  return (
    <>
      <AppWindow active="vibe-learning" crumb={crumb} size={FEATURE_WINDOW} pressedNav={tools.pressedNav}>
        {children}
      </AppWindow>
      {overlay ? <WindowLayer>{overlay}</WindowLayer> : null}
    </>
  );
}

/** 对话里的一轮：发送后用户消息浮出 → 工具行依次执行（每个 40 帧，间隔 45 帧）→ 回答逐段流出 */
function turnOf(frame: number, exchange: ChatTurn["exchange"], send: number, toolAt: number, answerAt: number, answerFrames: number, product?: ChatTurn["product"]): ChatTurn {
  return {
    exchange,
    user: frame >= send + 4 ? ramp(frame, send + 4, send + 20) : 0,
    tools: exchange.tools.map((_, i) => (frame >= toolAt + i * 45 ? ramp(frame, toolAt + i * 45, toolAt + i * 45 + 40) || 0.01 : 0)),
    answer: frame >= answerAt ? ramp(frame, answerAt, answerAt + answerFrames) : 0,
    product,
  };
}

export function createScenes(timeline: Timeline): Record<string, Scene> {
  const replayOf = (id: string) => timeline.chapters.find(chapter => chapter.chapter.id === id)?.replay ?? EMPTY_REPLAY;
  const ADD = replayOf("add");
  const ASKING = replayOf("ask");
  const OUTPUTS = replayOf("outputs");
  const PPTING = replayOf("ppt");
  const EDITING = replayOf("pptedit");
  const PODCASTING = replayOf("podcast");
  const QUIZGEN = replayOf("quizgen");
  const at = (replay: Replay) => (name: string) => mark(replay, name);
  const add = at(ADD);
  const asking = at(ASKING);
  const outs = at(OUTPUTS);
  const pp = at(PPTING);
  const ed = at(EDITING);
  const pod = at(PODCASTING);
  const qg = at(QUIZGEN);

  // —— 目录里的资料：落行时刻与之后的处理状态
  const landed = {
    flow: add("drop") + PACE.drag + 4,
    web: add("clip") + 40,
    video: add("video:add") + 24,
    card1: add("note:done") + 6,
    card2: add("note:done") + 10,
  };
  const phases: Record<keyof typeof landed, Phases> = {
    flow: [
      ["converting", 120],
      ["indexing", 90],
    ],
    web: [["indexing", 90]],
    // 视频边下边转：提问那一段里还在转录、索引
    video: [
      ["downloading", asking("type") + 20 - landed.video],
      ["transcribing", asking("send") - asking("type") - 20],
      ["indexing", 90],
    ],
    card1: [["indexing", 40]],
    card2: [["indexing", 40]],
  };
  function resourcesAt(frame: number): TreeResource[] {
    return SOURCES.map(source => {
      const id = source.id as keyof typeof landed;
      const from = landed[id];
      const status = statusAt(frame, from, phases[id]);
      const percent = status === "downloading" ? Math.min(99, Math.round(100 * ramp(frame, from, from + phases.video[0][1]))) : undefined;
      return { ...source, status, percent, appear: ramp(frame, from, from + 20) };
    });
  }

  // —— 目录里的产物：出现、生成中、生成完；PPT 在 AI 编辑时再转一次圈，右侧「改写中」
  const outputDefs: { id: string; kind: TreeOutput["kind"]; title: string; from: number; done: number; busy?: { from: number; to: number; flag: string } }[] = [
    { id: "hl", kind: "highlights", title: HIGHLIGHTS.title, from: outs("hl:start") + 8, done: outs("open:hl") - 20 },
    { id: "mm", kind: "mindmap", title: MINDMAP.title, from: outs("mm:start") + 8, done: outs("open:mm") - 16 },
    { id: "ppt", kind: "ppt", title: PPT.title, from: pp("card") + 4, done: pp("ppt:done"), busy: { from: ed("edit:start") + 8, to: ed("edit:done"), flag: "改写中" } },
    { id: "podcast", kind: "podcast", title: PODCAST.title, from: pod("pod:start") + 8, done: pod("pod:ready") },
    { id: "quiz", kind: "quiz", title: QUIZ.title, from: qg("quiz:start") + 8, done: qg("quiz:ready") },
  ];
  function outputsAt(frame: number): TreeOutput[] {
    return outputDefs.map(def => {
      const busy = def.busy && frame >= def.busy.from && frame < def.busy.to ? def.busy : undefined;
      return { id: def.id, kind: def.kind, title: def.title, generating: frame < def.done || !!busy, flag: busy?.flag, appear: def.from >= NEVER ? 0 : ramp(frame, def.from, def.from + 20) };
    });
  }

  // —— 对话：第一问在 ask 章发出，第二问（做 PPT）在 ppt 章
  const askTurn = (frame: number) => turnOf(frame, ASK, asking("send"), asking("tool:0"), asking("answer"), 70);
  /** PPT 的产物卡：一拍写一页（编排页面 N/6）→ 最后一拍「检查演示文稿」→「已生成」 */
  function pptTurn(frame: number, pressed: boolean): ChatTurn {
    const done = frame >= pp("ppt:done");
    const n = Math.floor(beatsSince(pp("card"), frame));
    const total = PPT.pages.length;
    const status = done ? "已生成" : n < 1 ? "编排页面" : n < total ? `编排页面 ${n}/${total}` : "检查演示文稿";
    return turnOf(frame, ASK_PPT, pp("send2"), pp("tool:gen"), pp("card"), 40, { kind: "ppt", title: PPT.title, status, running: !done, action: done ? "打开" : "查看", pressed });
  }

  function Workspace({
    tools,
    stage,
    dock,
    active,
    chat,
    overlay,
    outputMenu,
  }: {
    tools: SceneTools;
    stage?: ReactNode;
    dock?: number;
    active?: string;
    chat: (docked: boolean) => ReactNode;
    overlay?: ReactNode;
    outputMenu?: Parameters<typeof NotebookWorkspace>[0]["outputMenu"];
  }) {
    const { frame, pressing } = tools;
    const rowPressed = ["flow", "hl", "mm"].find(id => pressing(`row:${id}`));
    const pressed = pressing("add-resource") ? "add-resource" : pressing("add-output") ? "add-output" : rowPressed;
    return (
      <Window tools={tools} crumb={NB.title} overlay={overlay}>
        <NotebookWorkspace resources={resourcesAt(frame)} outputs={outputsAt(frame)} active={active} pressed={pressed} stage={stage} dock={dock} chat={chat} outputMenu={outputMenu} />
      </Window>
    );
  }

  /** 新建：列表页 →「新建 Notebook」→ 名称、描述 →「创建」→ 新卡片落进列表 → 点进去，镜头推近时 Notebook 从卡片的位置放大淡入 */
  const create: Scene = tools => {
    const { frame, mark, pressing, text } = tools;
    const confirm = mark("confirm");
    const enter = mark("enter");
    const dialog = span(frame, mark("create") + 4, confirm + 8, DIALOG_IN, DIALOG_OUT);
    const into = progress(frame, enter + 2, 26, ease.inOut);
    const list = (
      <Window
        tools={tools}
        overlay={<CreateNotebookDialog appear={dialog} title={text("title")} desc={text("desc")} caret={frame < mark("focus:desc") ? "title" : "desc"} pressed={pressing("create-confirm")} />}
      >
        <NotebookListPage pressedCreate={pressing("create")} created={{ item: { title: NB.title, desc: NB.goal, count: 0, time: "刚刚创建" }, appear: ramp(frame, confirm + 10, confirm + 34) }} />
      </Window>
    );
    if (into <= 0) return list;
    return (
      <>
        {into < 1 && list}
        <div className="absolute inset-0" style={{ opacity: into, transform: `scale(${0.92 + 0.08 * into})`, transformOrigin: "420px 215px" }}>
          <Workspace tools={tools} chat={docked => <VideoNoteChat variant="notebook" docked={docked} />} />
        </div>
      </>
    );
  };

  /** 被拖进来的文件：光标按住它从窗口右下拖到上传区，松手后淡掉。占位不动（量到的位置稳定），用 transform 移动 */
  function DraggedFile({ tools }: { tools: SceneTools }) {
    const { frame, mark, hit } = tools;
    const drop = mark("drop");
    const target = hit("select-to:pdf");
    const origin = { x: 1480, y: 820 };
    const t = progress(frame, drop, PACE.drag, dragEase);
    const opacity = span(frame, drop - 34, drop + PACE.drag + 6, 12, 8);
    if (opacity <= 0) return null;
    const dx = target ? (target.x - origin.x) * t : 0;
    const dy = target ? (target.y - origin.y) * t : 0;
    return (
      <div className="absolute z-[400]" style={{ left: origin.x - 80, top: origin.y - 20, opacity, transform: `translate(${dx}px, ${dy}px) rotate(${-4 * (1 - t)}deg)` }}>
        <span data-hit="select-from:pdf" className="bg-surface border-line-1 shadow-float rounded-tau-sm text-tau-body text-ink-1 flex h-10 w-[160px] items-center gap-2 border px-3">
          <span className="bg-danger/15 text-danger rounded-[4px] px-1 text-[10px] font-semibold">PDF</span>
          {NB.sources.flow.title}
        </span>
      </div>
    );
  }

  /** 添加资料：文件 → 网址 → 视频 → 笔记，一份份落进目录 */
  const addScene: Scene = tools => {
    const { frame, mark, pressing, text } = tools;
    const open = mark("open");
    const done = mark("note:done");
    const drop = mark("drop");
    const clip = mark("clip");
    const parse = mark("parse");
    const resolved = mark("resolved");
    const added = mark("video:add");
    let state: AddResourceState;
    if (frame < mark("tab:url")) {
      state = { tab: "file", dragOver: frame >= drop && frame < drop + PACE.drag, uploaded: frame >= drop + PACE.drag ? [NB.sources.flow.title] : [] };
    } else if (frame < mark("tab:video")) {
      const step = frame < clip ? undefined : frame < clip + 14 ? "fetching" : frame < clip + 28 ? "extracting" : frame < clip + 40 ? "saving" : "done";
      state = { tab: "url", url: text("url"), caret: frame < clip, step };
    } else if (frame < mark("tab:note")) {
      state = {
        tab: "video",
        provider: NB.video.provider,
        url: text("video"),
        caret: frame < parse,
        parsing: frame >= parse && frame < resolved,
        resolved: frame >= resolved ? { title: NB.sources.video.title, variants: NB.video.variants, selected: NB.video.selected, appear: ramp(frame, resolved, resolved + 12) } : undefined,
        step: frame < added ? undefined : frame < added + 24 ? "adding" : "done",
      };
    } else {
      state = { tab: "note" };
    }
    const pressed = (["clip", "parse", "add", "pick"] as const).find(name => pressing(name));
    const picked = NB.pickedNotes.filter((_, i) => frame >= mark(`pick:${i}`));
    const overlay = (
      <>
        <AddResourceDialog state={state} appear={span(frame, open + 4, done + 8, DIALOG_IN, DIALOG_OUT)} pressed={pressed} />
        <NotePickerDialog items={NB.pickerItems} picked={picked} appear={span(frame, mark("pick") + 4, done + 8, DIALOG_IN, DIALOG_OUT)} pressed={pressing("picker-add")} />
        <DraggedFile tools={tools} />
      </>
    );
    return <Workspace tools={tools} overlay={overlay} chat={docked => <VideoNoteChat variant="notebook" docked={docked} />} />;
  };

  /** 提问：居中对话里打字 → 发送 → 工具行翻资料 → 回答逐段流出；视频还在目录里转录、索引 */
  const ask: Scene = tools => {
    const { frame, mark, pressing, text, typing } = tools;
    const send = mark("send");
    const turns = frame >= send + 4 ? [askTurn(frame)] : [];
    return (
      <Workspace
        tools={tools}
        chat={docked => (
          <VideoNoteChat variant="notebook" docked={docked} turns={turns} input={frame < send + 4 ? text("chat") : ""} caret={typing("chat") || frame < send} pressedSend={pressing("send")} />
        )}
      />
    );
  };

  /** 整理产物：打开《心流》→ 底部「重点提炼」→ 生成 →「思维导图」→ 生成 → 依次点开，导图一拍长一层 */
  const outputs: Scene = tools => {
    const { frame, mark, pressing } = tools;
    const openFlow = mark("open:flow");
    const openHl = mark("open:hl");
    const openMm = mark("open:mm");
    const grow = mark("grow");
    const quick = pressing("quick:highlights") ? "highlights" : pressing("quick:mindmap") ? "mindmap" : undefined;
    const dock = frame < openFlow + 4 ? 0 : progress(frame, openFlow + 4, 26, ease.inOut);
    const stage = stageAt(frame, [
      { at: openFlow + 4, node: () => <ResourceReader title={NB.sources.flow.title} heading={FLOW_TEXT.heading} paragraphs={FLOW_TEXT.paragraphs} pressed={quick} chatOpen /> },
      { at: openHl + 4, node: () => <NoteView kind="highlights" title={HIGHLIGHTS.title} sections={HIGHLIGHT_SECTIONS} reveal={ramp(frame, openHl + 10, openMm)} chatOpen /> },
      {
        at: openMm + 4,
        node: () => <MindmapView title={MINDMAP.title} tree={MINDMAP} reveal={frame < grow ? ramp(frame, openMm + 4, grow) : Math.min(3, 1 + beatsSince(grow, frame, 14))} chatOpen />,
      },
    ]);
    const active = frame >= openMm + 4 ? "mm" : frame >= openHl + 4 ? "hl" : frame >= openFlow + 4 ? "flow" : undefined;
    const generating = frame < mark("mm:open") ? "highlights" : "mindmap";
    const dialog =
      generating === "highlights" ? span(frame, mark("hl:open") + 4, mark("hl:start") + 8, DIALOG_IN, DIALOG_OUT) : span(frame, mark("mm:open") + 4, mark("mm:start") + 8, DIALOG_IN, DIALOG_OUT);
    return (
      <Workspace
        tools={tools}
        stage={stage}
        dock={dock}
        active={active}
        overlay={<GenerateDialog kind={generating} resources={SOURCES} selected={["flow"]} appear={dialog} pressed={pressing("generate-start")} />}
        chat={docked => <VideoNoteChat variant="notebook" docked={docked} turns={[askTurn(frame)]} />}
      />
    );
  };

  // —— PPT：打开后点幻灯片翻页（横向滑过去），AI 编辑完第 3 页原地换成新版本，流程图半拍画一格
  const PAGE_TURN = 24;
  function pptAt(frame: number, editPressed?: boolean) {
    const turns = [pp("page:1"), pp("page:2")].map(t => t + 4);
    const index = turns.filter(t => frame >= t).length;
    const turnAt = turns[index - 1];
    const doneAt = ed("edit:done") + 4;
    const total = PPT.pages.length;
    const page = (i: number) => ({ page: PPT.pages[i], index: i });
    if (frame >= doneAt) {
      const build = beatsSince(doneAt + 6, frame, 10, 0.5);
      return (
        <PptView
          title={PPT.title}
          total={total}
          current={{ page: PPT.edited, index: PPT_EDIT.page, build }}
          previous={page(PPT_EDIT.page)}
          t={progress(frame, doneAt, 30, ease.out)}
          mode="fade"
          editPressed={editPressed}
          chatOpen
        />
      );
    }
    const t = turnAt === undefined ? 1 : progress(frame, turnAt, PAGE_TURN, ease.inOut);
    return <PptView title={PPT.title} total={total} current={page(index)} previous={index > 0 ? page(index - 1) : undefined} t={t} editPressed={editPressed} chatOpen />;
  }

  // —— 播客：写脚本 → 合成语音 N / 24 段 → 合并，生成好后浮出播放卡；播放后波形在播放头附近随拍起伏
  function podcastJob(frame: number): PodcastJob {
    const k = ramp(frame, pod("pod:start") + 8, pod("pod:ready") - 6);
    if (k < 0.25) return { phase: 0, synth: 0, ratio: 0.08 };
    if (k < 0.85) {
      const done = Math.floor(((k - 0.25) / 0.6) * PODCAST.lines);
      return { phase: 1, synth: done, ratio: 0.1 + (done / PODCAST.lines) * 0.75 };
    }
    return { phase: 2, synth: PODCAST.lines, ratio: 0.9 };
  }
  function podcastAt(frame: number, playPressed?: boolean) {
    const ready = pod("pod:ready");
    if (frame < ready) return <PodcastEpisode job={podcastJob(frame)} chatOpen />;
    const play = pod("play");
    const playing = frame >= play + 4;
    const b = playing ? beatsSince(play + 4, frame, 14) : 0;
    const frac = b - Math.floor(b);
    return (
      <PodcastEpisode time={playing ? (frame - play - 4) / FPS : 0} playing={playing} pulse={frac > 0 ? 1 - frac : 0} reveal={ramp(frame, ready, ready + 40)} playPressed={playPressed} chatOpen />
    );
  }

  /** 生成 PPT：右栏里让 AI 做一份 PPT → 产物卡一页页写 →「已生成」→ 打开 → 点幻灯片翻两页 */
  const pptScene: Scene = tools => {
    const { frame, mark, pressing, text, typing } = tools;
    const focus = mark("focus:chat");
    const send = mark("send2");
    const opened = mark("open:ppt");
    const turns = [askTurn(frame), ...(frame >= send + 4 ? [pptTurn(frame, pressing("product-open"))] : [])];
    const stage = stageAt(frame, [
      { at: 0, node: () => <MindmapView title={MINDMAP.title} tree={MINDMAP} reveal={3} chatOpen /> },
      { at: opened + 4, node: () => pptAt(frame) },
    ]);
    return (
      <Workspace
        tools={tools}
        stage={stage}
        active={frame >= opened + 4 ? "ppt" : "mm"}
        chat={docked => (
          <VideoNoteChat
            variant="notebook"
            docked={docked}
            turns={turns}
            input={frame < send + 4 ? text("chat2") : ""}
            caret={typing("chat2") || (frame >= focus && frame < send)}
            pressedSend={pressing("send")}
          />
        )}
      />
    );
  };

  const finalChat = (frame: number) => (docked: boolean) => <VideoNoteChat variant="notebook" docked={docked} turns={[askTurn(frame), pptTurn(frame, false)]} />;

  /** AI 编辑：「AI 编辑」→ 修改要求 →「开始改写」→ 目录里「改写中」→ 第 3 页原地换成带流程图的新版本 */
  const pptedit: Scene = tools => {
    const { frame, mark, pressing, text, typing } = tools;
    const open = mark("edit:open");
    const start = mark("edit:start");
    const dialog = span(frame, open + 4, start + 8, DIALOG_IN, DIALOG_OUT);
    return (
      <Workspace
        tools={tools}
        stage={pptAt(frame, pressing("ai-edit"))}
        active="ppt"
        overlay={
          <GenerateDialog
            kind="ppt_edit"
            resources={SOURCES}
            selected={[]}
            appear={dialog}
            edit={{ note: PPT.title, text: text("edit"), caret: typing("edit") || (frame >= open + 16 && frame < start) }}
            pressed={pressing("generate-start")}
          />
        }
        chat={finalChat(frame)}
      />
    );
  };

  /** 播客：「产物」旁的「+」→ 播客（插件）→ 双人对谈 →「开始生成」→ 写脚本、合成语音 → 播放 */
  const podcastScene: Scene = tools => {
    const { frame, mark, pressing } = tools;
    const menu = mark("menu");
    const pick = mark("menu:podcast");
    const start = mark("pod:start");
    const on = tools.under();
    const outputMenu = { appear: span(frame, menu + 4, pick + 6, 10, 10), highlighted: on?.startsWith("menu:") ? on : undefined };
    const started = frame >= start + 8;
    const stage = stageAt(frame, [
      { at: 0, node: () => pptAt(frame) },
      { at: start + 8, node: () => podcastAt(frame, pressing("podcast-play")) },
    ]);
    return (
      <Workspace
        tools={tools}
        stage={stage}
        active={started ? "podcast" : "ppt"}
        outputMenu={outputMenu}
        overlay={
          <GenerateDialog
            kind="podcast"
            resources={SOURCES}
            selected={SOURCES.map(source => source.id)}
            appear={span(frame, pick + 6, start + 8, DIALOG_IN, DIALOG_OUT)}
            podcast={{ format: frame >= mark("format") ? "duo" : "panel", pressedFormat: pressing("format:duo") ? "duo" : undefined }}
            pressed={pressing("generate-start")}
          />
        }
        chat={finalChat(frame)}
      />
    );
  };

  /** 测验的生成过程：题干半拍出一道，出满 10 道停下 */
  function quizProgress(frame: number, startPressed?: boolean) {
    const start = qg("quiz:start");
    const ready = qg("quiz:ready");
    const running = frame < ready;
    const count = running ? Math.min(QUIZ.total - 1, Math.floor(beatsSince(start + 10, frame, 8, 0.5))) : QUIZ.total;
    const seconds = Math.round(((Math.min(frame, ready) - start) / FPS) * 8);
    return (
      <TaskProgress
        kind="quiz"
        title={QUIZ.title}
        basedOn={SOURCE_TITLES}
        running={running}
        chars={count * 160}
        seconds={seconds}
        quiz={{ prompts: QUIZ.prompts.slice(0, count), total: QUIZ.total, startPressed }}
      />
    );
  }

  /** 测验生成：宣言散开 →「产物」旁的「+」→ 测验 → 生成设置 →「开始生成」→ 题目一道道出来 */
  const quizgen: Scene = tools => {
    const { frame, mark, pressing } = tools;
    const menu = mark("menu");
    const pick = mark("menu:quiz");
    const start = mark("quiz:start");
    const on = tools.under();
    const outputMenu = { appear: span(frame, menu + 4, pick + 6, 10, 10), highlighted: on?.startsWith("menu:") ? on : undefined };
    const started = frame >= start + 8;
    const stage = stageAt(frame, [
      { at: 0, node: () => podcastAt(frame) },
      { at: start + 8, node: () => quizProgress(frame) },
    ]);
    return (
      <Workspace
        tools={tools}
        stage={stage}
        active={started ? "quiz" : "podcast"}
        outputMenu={outputMenu}
        overlay={
          <GenerateDialog
            kind="quiz"
            resources={SOURCES}
            selected={SOURCES.map(source => source.id)}
            appear={span(frame, pick + 6, start + 8, DIALOG_IN, DIALOG_OUT)}
            pressed={pressing("generate-start")}
          />
        }
        chat={finalChat(frame)}
      />
    );
  };

  /** 作答状态：第 1 题单选，之后快进到第 10 题填空 */
  function answeringAt(tools: SceneTools): QuizAnswering {
    const { frame, mark, pressing, text, typing } = tools;
    const after = (name: string) => frame >= mark(name);
    const feedback = (name: string) => (after(name) ? ramp(frame, mark(name) + 4, mark(name) + 20) : 0);
    const a: QuizAnswering =
      frame < mark("q0:next") + 3
        ? { index: 0, picked: after("q0:pick") ? 1 : undefined, feedback: feedback("q0:submit") }
        : { index: 2, number: QUIZ.total, typed: text("cloze"), caret: typing("cloze") || (after("q1:focus") && !after("q1:submit")), feedback: feedback("q1:submit") };
    const last = (a.number ?? a.index + 1) === QUIZ.total;
    if (pressing("quiz-primary")) a.pressed = a.feedback > 0 ? (last ? "finish" : "next") : "submit";
    return a;
  }

  const RESULT = mark(replayOf("quiz"), "result");
  const resultOf = (tools: SceneTools) => ({ ...QUIZ.result, count: ramp(tools.frame, RESULT + 10, RESULT + 70), pressed: tools.pressing("quiz-done") });

  /** 测验：开始测验 → 作答、提交、看解析 → 第 10 题 → 完成 → 分数数上去 */
  const quiz: Scene = tools => {
    const { frame, mark, pressing } = tools;
    const start = mark("start");
    const finished = frame >= mark("result") + 4;
    return (
      <Workspace
        tools={tools}
        stage={quizProgress(frame, pressing("start-quiz"))}
        active="quiz"
        overlay={
          <QuizDialog
            title={QUIZ.title}
            total={QUIZ.total}
            questions={QUIZ.questions}
            appear={ramp(frame, start + 6, start + 20)}
            answering={finished ? undefined : answeringAt(tools)}
            result={finished ? resultOf(tools) : undefined}
          />
        }
        chat={finalChat(frame)}
      />
    );
  };

  /** 收尾：关掉成绩页，镜头拉远看完整的 Notebook */
  const outro: Scene = tools => {
    const { frame, mark } = tools;
    const closed = mark("closed");
    return (
      <Workspace
        tools={tools}
        stage={quizProgress(frame)}
        active="quiz"
        overlay={<QuizDialog title={QUIZ.title} total={QUIZ.total} questions={QUIZ.questions} appear={frame < closed + 4 ? 1 : 1 - ramp(frame, closed + 4, closed + 14)} result={resultOf(tools)} />}
        chat={finalChat(frame)}
      />
    );
  };

  return { create, add: addScene, ask, outputs, ppt: pptScene, pptedit, podcast: podcastScene, quizgen, quiz, outro };
}

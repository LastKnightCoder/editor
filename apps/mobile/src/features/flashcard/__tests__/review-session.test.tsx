import { Activity, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_FLASHCARD_SCHEDULE } from "@tau/shared/flashcard-schedule";
import type { Flashcard } from "../types";
import type { ReviewCardFaceProps, ReviewCardBackProps } from "../ReviewCard";
import { FlashcardReviewPage } from "../FlashcardReviewPage";
import { getCustomReviewSession, registerCustomReviewSession } from "../customStudyStore";

const harness = vi.hoisted(() => ({
  phase: "active" as "active" | "paused",
  front: undefined as ReviewCardFaceProps | undefined,
  back: undefined as (ReviewCardBackProps & { isCorrect: boolean | null }) | undefined,
  batch: vi.fn(),
  submit: vi.fn(),
  undo: vi.fn(),
  update: vi.fn(),
  get: vi.fn(),
  toast: vi.fn(),
  reset: vi.fn(),
  edit: vi.fn(),
  error: vi.fn(),
  reschedule: vi.fn(),
  restoreRescheduled: vi.fn(),
  getCards: vi.fn(),
  speak: vi.fn(),
  stopSpeech: vi.fn(),
  autoFront: false,
  sessionId: undefined as string | undefined,
  backHandler: undefined as (() => boolean) | undefined,
}));
vi.mock("../../../services/editorKit", () => ({ useMobileContentKit: () => ({}) }));
vi.mock("@tau/editor", () => ({ Editor: () => null }));
vi.mock("../../../router", () => ({
  useBackHandler: (handler: () => boolean) => {
    harness.backHandler = handler;
  },
}));
vi.mock("../../../router/pageLifecycle", () => ({
  useOptionalPageInstanceContext: () => ({ phase: harness.phase }),
}));
vi.mock("../../../hooks/useKeepScreenAwake", () => ({ useKeepScreenAwake: () => undefined }));
vi.mock("../../../hooks/useScrollState", () => ({ useEdgeFade: () => undefined }));
vi.mock("../../../components/toast", () => ({ toast: harness.toast }));
vi.mock("../../../components/MobileConfirmDialog", () => ({ MobileConfirmDialog: () => null }));
vi.mock("../../../components/BottomSheet", () => ({
  BottomSheet: ({ open, children }: { open: boolean; children: import("react").ReactNode }) =>
    open ? <div>{children}</div> : null,
}));
vi.mock("../../../components/SnapSheet", () => ({
  SnapSheet: Object.assign(() => null, { Handle: () => null, FixedFooterScroll: () => null }),
}));
vi.mock("../../../components/ActionSheet", () => ({
  ActionSheet: ({
    open,
    items,
  }: {
    open: boolean;
    items: Array<{ label: string; onClick(): void }>;
  }) =>
    open ? (
      <div>
        {items.map(item => (
          <button key={item.label} data-action={item.label} onClick={item.onClick}>
            {item.label}
          </button>
        ))}
      </div>
    ) : null,
}));
vi.mock("../i18n", () => ({
  useFlashcardI18n: () => undefined,
  flashcardDisplayContext: () => ({}),
  flashcardTranslator: { t: (key: string) => key },
  flashcardCount: (key: string) => key,
}));
vi.mock("../constants", () => ({
  REVIEW_RATINGS: ["hard", "struggle", "normal", "easy"].map(value => ({
    value,
    message: value,
    color: "black",
  })),
  nextIntervalPreview: () => "",
  formatDurationSpan: () => "30m",
}));
vi.mock("../ReviewCard", () => ({
  ReviewCardFront: (props: ReviewCardFaceProps) => {
    harness.front = props;
    return <div data-front={props.card.id} />;
  },
  ReviewCardBack: (props: ReviewCardBackProps & { isCorrect: boolean | null }) => {
    harness.back = props;
    return <div data-back={props.card.id} />;
  },
  ReferenceEntry: () => null,
}));
vi.mock("../useAnswerJudgement", () => ({
  useAnswerJudgement: () => ({
    reset: harness.reset,
    judge: vi.fn(),
    isConfigured: false,
    result: null,
  }),
}));
vi.mock("../queries", () => ({
  useFlashcardDecks: () => ({ data: [{ id: 1, meta: { schedule: { learnAheadMinutes: 60 } } }] }),
  useFlashcardSchedule: () => ({
    data: { ...DEFAULT_FLASHCARD_SCHEDULE, ttsAutoPlayFront: harness.autoFront },
  }),
  fetchPlannedReviewBatch: harness.batch,
  invalidateFlashcardDeckStats: () => undefined,
  invalidateFlashcardQueries: () => undefined,
}));
vi.mock("../useMobileFlashcardTts", () => ({
  useMobileFlashcardTts: () => ({
    supported: true,
    speaking: false,
    loading: false,
    speak: harness.speak,
    stop: harness.stopSpeech,
  }),
}));
vi.mock("../../../services/tauri", () => ({
  flashcardSubmitReview: harness.submit,
  flashcardUndoReview: harness.undo,
  flashcardUpdateCard: harness.update,
  flashcardGetCard: harness.get,
  flashcardGetCards: harness.getCards,
  flashcardRescheduleCards: harness.reschedule,
  flashcardRestoreRescheduled: harness.restoreRescheduled,
}));

const card = (id: number): Flashcard => ({
  id,
  deckId: 1,
  type: "boolean",
  prompt: [],
  detail: [],
  data: { booleanAnswer: true },
  tags: [],
  difficulty: "standard",
  dueTime: 0,
  lastReviewTime: null,
  reviewCount: 0,
  memoryStability: null,
  memoryDifficulty: null,
  status: "new",
  references: [],
  createTime: 0,
  updateTime: 0,
});
let host: HTMLDivElement;
let root: Root;
const render = () =>
  root.render(
    <Activity mode={harness.phase === "paused" ? "hidden" : "visible"}>
      <FlashcardReviewPage
        deckId={-1}
        sessionId={harness.sessionId}
        onRequestClose={() => undefined}
        onEditCard={harness.edit}
        onError={harness.error}
      />
    </Activity>
  );
const button = (label: string) => {
  const target = [...host.querySelectorAll("button")].find(
    item => item.textContent?.trim() === label
  );
  if (!target) throw new Error(`missing action ${label}`);
  return target;
};
const reveal = async () => {
  await act(async () => harness.front?.onAnswerChange({ boolean: true }));
  await act(async () =>
    host.querySelector("[data-front]")?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
  );
};
const rate = async () => {
  await reveal();
  await act(async () => button("normal").click());
};
const menu = async (action: string) => {
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="ui.cardActions"]')?.click()
  );
  await act(async () =>
    host.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)?.click()
  );
};

beforeEach(async () => {
  vi.clearAllMocks();
  harness.phase = "active";
  harness.autoFront = false;
  harness.front = undefined;
  harness.back = undefined;
  harness.sessionId = undefined;
  harness.getCards.mockImplementation(async (ids: number[]) => ids.map(card));
  harness.reschedule.mockImplementation(async ({ cardIds }: { cardIds: number[] }) => ({
    cards: cardIds.map(id => ({ ...card(id), dueTime: Date.now() + 7 * 86400000 })),
    previous: cardIds.map(id => ({ cardId: id })),
  }));
  harness.restoreRescheduled.mockImplementation(async (previous: Array<{ cardId: number }>) =>
    previous.map(item => card(item.cardId))
  );
  harness.batch.mockResolvedValue([]).mockResolvedValueOnce([card(1), card(2)]);
  harness.submit.mockImplementation(async (id: number) => ({
    ...card(id),
    status: "review",
    undo: { cardId: id, reviewId: id, previous: card(id) },
    isInSessionStep: false,
  }));
  harness.update.mockImplementation(async (id: number, patch: Partial<Flashcard>) => ({
    ...card(id),
    ...patch,
    data:
      patch.status === "suspended"
        ? {
            ...card(id).data,
            srs: {
              learning: null,
              lapses: 0,
              suspendedStatus: "new",
              suspensionToken: `pause-${id}`,
            },
          }
        : card(id).data,
  }));
  harness.undo.mockImplementation(async receipt => ({ card: card(receipt.cardId), siblings: [] }));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => render());
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const repeatFirst = async () => {
  harness.submit.mockResolvedValueOnce({
    ...card(1),
    status: "learning",
    dueTime: Date.now() + 30 * 60_000,
    reviewCount: 1,
    memoryStability: 2.3,
    isInSessionStep: true,
    data: { booleanAnswer: true, srs: { learning: { kind: "new", stepIndex: 1 }, lapses: 0 } },
    undo: { cardId: 1, reviewId: 1, previous: card(1) },
  });
  await rate();
  expect(harness.front?.card.id).toBe(2);
  await rate();
  expect(harness.front?.card.id).toBe(1);
};

describe("移动复习会话边界", () => {
  it("只开正面自动朗读时，同卡进入下一轮学习仍会再次朗读", async () => {
    await act(async () => root.unmount());
    root = createRoot(host);
    harness.autoFront = true;
    const only = {
      ...card(1),
      prompt: [{ type: "paragraph", children: [{ type: "formatted", text: "问题" }] }],
    };
    harness.batch.mockReset().mockResolvedValue([]).mockResolvedValueOnce([only]);
    harness.submit.mockResolvedValueOnce({
      ...only,
      status: "learning",
      dueTime: Date.now() + 60000,
      isInSessionStep: true,
      data: { booleanAnswer: true, srs: { learning: { kind: "new", stepIndex: 1 }, lapses: 0 } },
      undo: { cardId: 1, reviewId: 1, previous: card(1) },
    });
    await act(async () => render());
    expect(harness.speak).toHaveBeenCalledOnce();
    await rate();
    expect(harness.front?.card.id).toBe(1);
    expect(harness.speak).toHaveBeenCalledTimes(2);
  });
  it("改期移除当前卡，撤销在当前位置恢复且保留下一张", async () => {
    await menu("ui.reschedule");
    await act(async () => button("ui.save").click());
    expect(harness.front?.card.id).toBe(2);
    const action = harness.toast.mock.calls.find(call => call[0].action)?.[0].action;
    await act(async () => action.onClick());
    expect(harness.front?.card.id).toBe(1);
    await rate();
    expect(harness.front?.card.id).toBe(2);
  });

  it("改期为今天的卡重新进入续批后仍可撤销评分", async () => {
    harness.reschedule.mockResolvedValueOnce({ cards: [card(1)], previous: [{ cardId: 1 }] });
    await menu("ui.reschedule");
    await act(async () => button("reschedule.today").click());
    await act(async () => button("ui.save").click());
    harness.batch.mockResolvedValueOnce([card(1)]);
    await rate();
    harness.batch.mockResolvedValueOnce([card(1)]);
    await act(async () => button("ui.moreCardsAreDueReviewAnotherBatch").click());
    expect(harness.front?.card.id).toBe(1);
    await rate();
    await act(async () => button("ui.undo").click());
    expect(host.querySelector('[data-front="1"]')).not.toBeNull();
  });

  it("编辑保活保留自定义会话，终止返回释放会话配置", async () => {
    const id = registerCustomReviewSession({
      cardIds: [1, 2],
      practiceOnly: true,
      title: "practice",
    });
    harness.sessionId = id;
    await act(async () => render());
    harness.phase = "paused";
    await act(async () => render());
    expect(getCustomReviewSession(id)?.cardIds).toEqual([1, 2]);
    harness.phase = "active";
    await act(async () => render());
    expect(harness.backHandler?.()).toBe(false);
    expect(getCustomReviewSession(id)).toBeNull();
  });
  it("全库按卡组窗口重排，末尾重考卡暂停撤销后仍可继续", async () => {
    await repeatFirst();
    await menu("ui.suspendCard");
    expect(host.querySelector("[data-front]")).toBeNull();
    const action = harness.toast.mock.calls.find(call => call[0].action)?.[0].action;
    await act(async () => action.onClick());
    expect(host.querySelector('[data-front="1"]')).not.toBeNull();
    expect(harness.error).not.toHaveBeenCalled();
  });

  it("完成最后一张后可连续撤销至原队列", async () => {
    await repeatFirst();
    await rate();
    expect(host.querySelector("[data-front]")).toBeNull();
    await act(async () => button("ui.undo").click());
    expect(harness.front?.card.id).toBe(1);
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="ui.undo"]')?.click());
    expect(harness.front?.card.id).toBe(2);
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="ui.undo"]')?.click());
    expect(harness.front?.card.id).toBe(1);
    expect(host.querySelector<HTMLButtonElement>('[aria-label="ui.undo"]')?.disabled).toBe(true);
  });

  it("编辑返回后使用新内容并清除旧作答与判分", async () => {
    await rate();
    await reveal();
    expect(harness.back?.isCorrect).toBe(true);
    await menu("ui.editCard");
    harness.get.mockResolvedValue({ ...card(2), data: { booleanAnswer: false } });
    harness.phase = "paused";
    await act(async () => render());
    harness.phase = "active";
    await act(async () => render());
    expect(host.querySelector('[data-front="2"]')).not.toBeNull();
    expect(host.querySelector<HTMLButtonElement>('[aria-label="ui.undo"]')?.disabled).toBe(false);
    expect(harness.front?.card.data.booleanAnswer).toBe(false);
    expect(harness.front?.answer).toEqual({});
    expect(harness.back?.isCorrect).toBeNull();
  });

  it("跳过当前卡到队尾后先处理下一张", async () => {
    await menu("ui.skipForLater");
    expect(harness.front?.card.id).toBe(2);
    await rate();
    expect(harness.front?.card.id).toBe(1);
  });
});

describe("撤销与编辑、暂停交叉", () => {
  it("编辑后撤销先前评分仍保留待学卡的新答案", async () => {
    await rate();
    await menu("ui.editCard");
    harness.get.mockResolvedValue({ ...card(2), data: { booleanAnswer: false } });
    harness.phase = "paused";
    await act(async () => render());
    harness.phase = "active";
    await act(async () => render());
    expect(harness.front?.card.data.booleanAnswer).toBe(false);
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="ui.undo"]')?.click());
    expect(harness.front?.card.id).toBe(1);
    await rate();
    expect(harness.front?.card.id).toBe(2);
    expect(harness.front?.card.data.booleanAnswer).toBe(false);
  });
  it("暂停下一张后撤销先前评分不应让暂停卡复活", async () => {
    await rate();
    await menu("ui.suspendCard");
    expect(harness.update).toHaveBeenCalledWith(2, { status: "suspended" });
    expect(host.querySelector('[data-front="2"]')).toBeNull();
    await act(async () => button("ui.undo").click());
    await rate();
    expect(host.querySelector('[data-front="2"]')).toBeNull();
  });
});

describe("续批并发与暂停撤销交叉", () => {
  it("暂停撤销与评分撤销交叉不应重复插入待学卡", async () => {
    await rate();
    await menu("ui.suspendCard");
    const action = harness.toast.mock.calls.find(call => call[0].action)?.[0].action;
    await act(async () => button("ui.undo").click());
    await act(async () => action.onClick());
    expect(harness.front?.card.id).toBe(2);
    await rate();
    expect(harness.front?.card.id).toBe(1);
    await rate();
    expect(host.querySelector("[data-front]")).toBeNull();
  });
  it("续批加载中撤销评分不应被迟到结果覆盖", async () => {
    await rate();
    harness.batch.mockResolvedValueOnce([card(3)]);
    await rate();
    let release!: (cards: Flashcard[]) => void;
    harness.batch.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          release = resolve;
        })
    );
    await act(async () => button("ui.moreCardsAreDueReviewAnotherBatch").click());
    expect(button("ui.undo").disabled).toBe(true);
    await act(async () => button("ui.undo").click());
    expect(harness.undo).not.toHaveBeenCalled();
    await act(async () => release([card(3)]));
    expect(harness.front?.card.id).toBe(3);
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="ui.undo"]')?.click());
    expect(harness.front?.card.id).toBe(2);
  });
  it("续批失败后释放操作锁，仍能撤销上一张", async () => {
    await rate();
    harness.batch.mockResolvedValueOnce([card(3)]);
    await rate();
    let fail!: (reason: Error) => void;
    harness.batch.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        })
    );
    await act(async () => button("ui.moreCardsAreDueReviewAnotherBatch").click());
    expect(button("ui.undo").disabled).toBe(true);
    await act(async () => fail(new Error("queue unavailable")));
    expect(harness.error).toHaveBeenCalled();
    expect(button("ui.undo").disabled).toBe(false);
    await act(async () => button("ui.undo").click());
    expect(harness.front?.card.id).toBe(2);
  });

  it("退出后迟到的续批结果不再改变队列", async () => {
    await rate();
    harness.batch.mockResolvedValueOnce([card(3)]);
    await rate();
    let release!: (cards: Flashcard[]) => void;
    harness.batch.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          release = resolve;
        })
    );
    await act(async () => button("ui.moreCardsAreDueReviewAnotherBatch").click());
    await act(async () => button("ui.stopHere").click());
    await act(async () => release([card(3)]));
    expect(host.querySelector("[data-front]")).toBeNull();
  });
});

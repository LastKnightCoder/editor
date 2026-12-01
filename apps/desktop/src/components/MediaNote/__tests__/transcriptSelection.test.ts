import { expect, it } from "vitest";
import { groupTranscriptExcerpts, readTranscriptExcerpts } from "../transcriptSelection";

it("跨说话人划选按归属分组，保留首尾选中的字且不混入时间戳和名字", () => {
  const root = document.createElement("div");
  root.innerHTML =
    '<button>甲</button><div data-segment-index="0"><span>00:00</span><span data-transcript-text>前半句后半句</span></div><div data-segment-index="1"><span data-transcript-text>同一个人</span></div><button>乙</button><div data-segment-index="2"><span>00:02</span><span data-transcript-text>回答结束</span></div>';
  const spans = root.querySelectorAll("[data-transcript-text]");
  const range = document.createRange();
  const start = spans[0].firstChild;
  const end = spans[2].firstChild;
  if (!start || !end) throw new Error("Missing transcript fixture text");
  range.setStart(start, 3);
  range.setEnd(end, 2);
  const segments = [
    { start: 0, end: 1000, text: "前半句后半句", speakerId: "S1" },
    { start: 1000, end: 2000, text: "同一个人", speakerId: "S1" },
    { start: 2000, end: 3000, text: "回答结束", speakerId: "S2" },
  ];
  expect(groupTranscriptExcerpts(readTranscriptExcerpts(root, range, segments))).toEqual([
    { text: "后半句\n同一个人", segment: segments[0] },
    { text: "回答", segment: segments[2] },
  ]);
});

it("只选中了时间戳时不产生错误署名的摘录", () => {
  const root = document.createElement("div");
  root.innerHTML =
    '<div data-segment-index="0"><span>00:00</span><span data-transcript-text>正文</span></div>';
  const range = document.createRange();
  const timestamp = root.querySelector("span");
  if (!timestamp) throw new Error("Missing timestamp fixture");
  range.selectNodeContents(timestamp);
  expect(readTranscriptExcerpts(root, range, [{ start: 0, end: 1000, text: "正文" }])).toEqual([]);
});

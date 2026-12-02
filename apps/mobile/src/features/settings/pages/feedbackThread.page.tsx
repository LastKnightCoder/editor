// 反馈对话页定义：对某条自己的反馈查看开发者回复并追加补充；返回与键盘抬起由路由与 mobile-kb-screen 承载。

/* eslint-disable react-refresh/only-export-components -- 页面声明由宿主 glob 注册。 */
import { createPageSchema, definePage, paramString, usePage } from "../../../router";
import { FeedbackThreadPage } from "../feedback/FeedbackThreadPage";

const schema = createPageSchema({ feedbackId: paramString() });

function FeedbackThreadScreen() {
  const { params } = usePage<typeof schema.type>();
  return <FeedbackThreadPage key={params.feedbackId} feedbackId={params.feedbackId} />;
}

export default definePage({
  key: "feedbackThread",
  match: "params",
  getId: params => params.feedbackId,
  params: schema.schema,
  component: FeedbackThreadScreen,
});

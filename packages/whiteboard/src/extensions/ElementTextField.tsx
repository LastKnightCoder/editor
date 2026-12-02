import { IElementTextField, type ElementTextFieldProps } from "./elementTextFieldService";
import { useWhiteboardAPI } from "./authorApi";

/** 插件元素的协作文本输入，绑定 collaboration.textFields 中声明的字段。 */
export function ElementTextField(props: ElementTextFieldProps) {
  const { Input } = useWhiteboardAPI().getService(IElementTextField);
  return <Input {...props} />;
}

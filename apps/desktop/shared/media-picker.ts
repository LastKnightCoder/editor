export interface MediaPickerRequest {
  kind: "picker";
  pluginId: string;
  multiple: boolean;
  initialUrl?: string;
}

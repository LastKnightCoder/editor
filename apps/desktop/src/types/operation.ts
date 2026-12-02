export interface Operation {
  id: number;
  operation_time: number;
  operation_id: number;
  operation_content_type: string;
  operation_action: string;
  subject?: string | null;
}

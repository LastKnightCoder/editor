import { command } from "@tau/rpc";

export const DEFAULT_QUICK_TODO_SHORTCUT = "Mod+Alt+T";
export interface QuickTodoShortcut {
  combo: string;
  registered: boolean;
}

export const quickTodoShortcutCommands = {
  read: command<[], QuickTodoShortcut>("setting:read-quick-todo-shortcut"),
  update: command<[string], QuickTodoShortcut>("setting:update-quick-todo-shortcut"),
};

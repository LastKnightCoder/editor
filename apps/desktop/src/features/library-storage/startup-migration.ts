import type { LibraryMoveState } from "@/commands/contracts/library-storage";
import { readLibraryMoves } from "@/commands/library-storage";

export async function waitForLibraryMigration(
  render: (operation: LibraryMoveState) => void
): Promise<void> {
  for (;;) {
    const state = await readLibraryMoves();
    if (!state.blocking) return;
    const operation = state.operations.find(
      item => item.status === "running" || item.status === "queued"
    );
    if (operation) render(operation);
    await new Promise(resolve => setTimeout(resolve, 300));
  }
}

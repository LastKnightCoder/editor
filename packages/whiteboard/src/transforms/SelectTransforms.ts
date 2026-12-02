import { Selection, Board } from "../types";

export class SelectTransforms {
  static updateSelectArea(
    board: Board,
    selection: Partial<Selection>,
    preserveEnteredGroup = false
  ) {
    board.apply(
      {
        type: "set_selection",
        preserveEnteredGroup,
        properties: board.selection,
        newProperties: selection,
      },
      false
    );
  }
}

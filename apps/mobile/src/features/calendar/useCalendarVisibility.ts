import { useMutation, useMutationState, useQueryClient } from "@tanstack/react-query";
import * as tauri from "../../services/tauri";
import type { Calendar } from "./types";

const VISIBILITY_MUTATION_KEY = ["calendar", "visibility"];

function calendarId(value: unknown): number | null {
  return value != null && typeof value === "object" && "id" in value && typeof value.id === "number"
    ? value.id
    : null;
}

export function useCalendarVisibility(onError: (error: unknown) => void) {
  const client = useQueryClient();
  const pendingIds = useMutationState({
    filters: { mutationKey: VISIBILITY_MUTATION_KEY, status: "pending" },
    select: mutation => calendarId(mutation.state.variables),
  });
  const mutation = useMutation({
    mutationKey: VISIBILITY_MUTATION_KEY,
    mutationFn: (patch: { id: number; visible: boolean }) => tauri.calendarUpdate(patch),
    onSuccess: calendar => {
      client.setQueryData<Calendar[]>(["calendar", "calendars"], previous =>
        previous?.map(item => (item.id === calendar.id ? calendar : item))
      );
      return client.invalidateQueries({ queryKey: ["calendar"] });
    },
    onError,
  });
  return {
    isUpdating: (id: number) => pendingIds.includes(id),
    toggle: (calendar: Calendar) => {
      if (
        client.isMutating({
          mutationKey: VISIBILITY_MUTATION_KEY,
          predicate: mutation => calendarId(mutation.state.variables) === calendar.id,
        })
      )
        return;
      mutation.mutate({ id: calendar.id, visible: !calendar.visible });
    },
  };
}

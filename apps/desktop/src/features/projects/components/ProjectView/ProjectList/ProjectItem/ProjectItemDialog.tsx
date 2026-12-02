import { useRef, useState, type ReactNode } from "react";
import { useMemoizedFn } from "ahooks";

export function ProjectItemDialog({ open, children }: { open: boolean; children: ReactNode }) {
  const [visited, setVisited] = useState(open);
  if (open && !visited) setVisited(true);
  return visited ? children : null;
}

export function useProjectItemDialog() {
  const [open, changeOpen] = useState(false);
  const [retained, setRetained] = useState(false);
  const current = useRef(false);
  const setOpen = useMemoizedFn((next: boolean) => {
    current.current = next;
    if (next) setRetained(true);
    changeOpen(next);
  });
  const afterClose = useMemoizedFn(() => {
    if (!current.current) setRetained(false);
  });
  return { open, setOpen, retained, afterClose };
}

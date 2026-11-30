export function rangePriorities<T extends { start: number; end: number; type: number }>(
  records: readonly T[],
  limit: number
) {
  const events: { at: number; index: number; on: boolean }[] = [],
    active = new Set<number>(),
    heaps = new Map<number, number[]>();
  for (const [index, record] of records.entries()) {
    const start = Math.min(limit, record.start),
      end = Math.min(limit, record.end);
    if (start < end) events.push({ at: start, index, on: true }, { at: end, index, on: false });
  }
  events.sort((a, b) => a.at - b.at || Number(a.on) - Number(b.on));
  let event = 0;
  return {
    boundaries: [...new Set([0, ...events.map(entry => entry.at), limit])],
    at(position: number): T[] {
      while (event < events.length && events[event].at <= position) {
        const change = events[event++],
          type = records[change.index].type;
        if (!change.on) {
          active.delete(change.index);
          continue;
        }
        active.add(change.index);
        const heap = heaps.get(type) ?? [];
        heap.push(change.index);
        let index = heap.length - 1;
        while (index > 0) {
          const parent = (index - 1) >> 1;
          if (heap[parent] >= change.index) break;
          heap[index] = heap[parent];
          index = parent;
        }
        heap[index] = change.index;
        heaps.set(type, heap);
      }
      const result: T[] = [];
      for (const heap of heaps.values()) {
        while (heap.length && !active.has(heap[0])) {
          const last = heap.pop();
          if (!heap.length || last === undefined) break;
          let index = 0;
          while (index * 2 + 1 < heap.length) {
            let child = index * 2 + 1;
            if (child + 1 < heap.length && heap[child + 1] > heap[child]) child++;
            if (heap[child] <= last) break;
            heap[index] = heap[child];
            index = child;
          }
          heap[index] = last;
        }
        if (heap.length) result.push(records[heap[0]]);
      }
      return result;
    },
  };
}

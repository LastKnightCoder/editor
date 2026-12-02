export const MAX_EVENT_LOCATION_LENGTH = 500;

export function truncateEventLocation(value: string): string {
  return Array.from(value).slice(0, MAX_EVENT_LOCATION_LENGTH).join("");
}

export function normalizeEventLocation(value: string | null | undefined): string | null {
  return value ? truncateEventLocation(value.trim()) || null : null;
}

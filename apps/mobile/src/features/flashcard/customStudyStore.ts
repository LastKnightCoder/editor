export interface CustomReviewLaunchConfig {
  cardIds: number[];
  practiceOnly: boolean;
  title: string;
}

const customLaunchStore = new Map<string, CustomReviewLaunchConfig>();

export function registerCustomReviewSession(config: CustomReviewLaunchConfig): string {
  const id = `cs-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  customLaunchStore.set(id, config);
  return id;
}

export function getCustomReviewSession(sessionId: string): CustomReviewLaunchConfig | null {
  return customLaunchStore.get(sessionId) ?? null;
}

export function clearCustomReviewSession(sessionId: string): void {
  customLaunchStore.delete(sessionId);
}

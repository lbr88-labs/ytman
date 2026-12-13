import { channelUrl } from '../../core/export/table';
import { recommendChannels, type Recommendation } from '../../core/scoring/recommend';
import type { HistoryEntry, YtmanSettings } from '../../core/types';

export interface RecommendationRow extends Recommendation {
  url: string;
  scoreLabel: string;
}

export function buildRecommendationRows(input: {
  entries: readonly HistoryEntry[];
  subscribedIds: ReadonlySet<string>;
  dismissedIds: ReadonlySet<string>;
  settings: Pick<YtmanSettings, 'windowDays' | 'minRecentVideos' | 'halfLifeDays'>;
  now: number;
  includeDismissed?: boolean;
}): RecommendationRow[] {
  return recommendChannels({
    entries: input.entries,
    subscribedIds: input.subscribedIds,
    dismissedIds: input.dismissedIds,
    now: input.now,
    windowDays: input.settings.windowDays,
    minUniqueVideos: input.settings.minRecentVideos,
    halfLifeDays: input.settings.halfLifeDays,
    includeDismissed: input.includeDismissed,
  }).map((row) => ({
    ...row,
    url: channelUrl(row.channelId),
    scoreLabel: row.score.toFixed(1),
  }));
}

export function discoverSummary(count: number): string {
  return count === 1 ? '1 channel to subscribe to' : `${count} channels to subscribe to`;
}

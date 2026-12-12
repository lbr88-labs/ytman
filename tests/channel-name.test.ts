import { describe, expect, it } from 'vitest';
import { enrichHistoryNames, missingChannelName, parseChannelHeaderName, parseRssChannelName } from '../src/core/youtube/channel-name';
import { recommendChannels } from '../src/core/scoring/recommend';
import type { HistoryEntry } from '../src/core/types';

const CHANNEL = 'UC9-y-6csu5WGm29I7JjWpNA';

describe('channel name enrichment', () => {
  it('reads the author from a channel RSS feed and the title from an InnerTube header', () => {
    const xml = `<?xml version="1.0"?><feed><author><name>Computerphile</name><uri>https://www.youtube.com/channel/${CHANNEL}</uri></author></feed>`;
    expect(parseRssChannelName(xml)).toBe('Computerphile');
    expect(parseRssChannelName('<feed><author><name>Tom &amp; Jerry</name></author></feed>')).toBe('Tom & Jerry');
    expect(
      parseChannelHeaderName({
        metadata: { channelMetadataRenderer: { title: 'Computerphile', externalId: CHANNEL } },
      }),
    ).toBe('Computerphile');
  });

  it('looks up a display name when history only stored the channel id', async () => {
    const entries: HistoryEntry[] = [
      {
        videoId: 'abcdefghijk',
        title: 'A video',
        channelId: CHANNEL,
        channelName: CHANNEL,
        watchedAt: 1_700_000_000_000,
        sectionLabel: 'Today',
      },
      {
        videoId: 'bbcdefghijk',
        title: 'Named already',
        channelId: 'UCabcdefghijklmnopqrstuv',
        channelName: 'Veritasium',
        watchedAt: 1_700_000_000_000,
        sectionLabel: 'Today',
      },
    ];
    expect(missingChannelName(CHANNEL, CHANNEL)).toBe(true);
    const calls: string[] = [];
    const enriched = await enrichHistoryNames(entries, async (channelId) => {
      calls.push(channelId);
      return channelId === CHANNEL ? 'Computerphile' : undefined;
    });
    expect(calls).toEqual([CHANNEL]);
    expect(enriched[0]?.channelName).toBe('Computerphile');
    expect(enriched[1]?.channelName).toBe('Veritasium');
    const rows = recommendChannels({
      entries: enriched,
      subscribedIds: new Set(),
      dismissedIds: new Set(),
      now: 1_700_000_000_000,
      windowDays: 90,
      minUniqueVideos: 1,
      halfLifeDays: 30,
    });
    expect(rows.map((row) => row.channelName).sort()).toEqual(['Computerphile', 'Veritasium']);
  });
});

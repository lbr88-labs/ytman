import { describe, expect, it } from 'vitest';
import { buildAuthorizationHeader, parseDataSyncId, readCookie, resolveUserSessionId } from '../src/core/youtube/auth';
import { createPageSession } from '../src/core/youtube/session';
import { parseHistoryPage, parseSubscriptionPage, parseUploadsPage } from '../src/core/youtube/parse';
import { parseHistoryHeader, parseRelativeTime } from '../src/core/time';
import { toCsv } from '../src/core/export/table';
import { sanitizeSettings } from '../src/core/settings';

const NOW = new Date(2026, 11, 12, 15, 0, 0).getTime();

describe('YouTube session auth and parsing', () => {
  it('builds the modern SAPISIDHASH header with the user session id', async () => {
    const header = await buildAuthorizationHeader({
      cookies: { sapisid: 's0', secure1p: 's1', secure3p: 's3' },
      origin: 'https://music.youtube.com',
      userSessionId: 'user_session',
      nowMs: 1_700_000_000_000,
    });
    expect(header).toBe(
      'SAPISIDHASH 1700000000_e62c83785193599f21223e35ba49e8c78967aae2_u SAPISID1PHASH 1700000000_d203afad737b9b14c294fd43d9d5b66da64d72ec_u SAPISID3PHASH 1700000000_992fdea0264fba143edc391950741889005ca09e_u',
    );
    expect(parseDataSyncId('delegated||user')).toEqual({ delegatedSessionId: 'delegated', userSessionId: 'user' });
    expect(parseDataSyncId('primary||')).toEqual({ delegatedSessionId: null, userSessionId: 'primary' });
    expect(resolveUserSessionId({ DATASYNC_ID: 'primary||' })).toBe('primary');
    expect(readCookie('FOO=1; SAPISID=abc%2Fdef; BAR=2', 'SAPISID')).toBe('abc/def');
  });

  it('posts a subscription browse with English hl and a session hash', async () => {
    const captured: { url: string; body: { browseId?: string; context: { client: { hl: string } } }; authorization: string } = {
      url: '',
      body: { context: { client: { hl: '' } } },
      authorization: '',
    };
    const session = createPageSession({
      origin: 'https://www.youtube.com',
      now: () => 1_700_000_000_000,
      sleep: async () => {},
      getCookie: () => 'SAPISID=s0',
      getYtcfg: () => ({
        get: (key: string) =>
          ({
            INNERTUBE_API_KEY: 'testkey',
            INNERTUBE_CONTEXT: { client: { clientName: 'WEB', clientVersion: '2.20260101.00.00', hl: 'fr' } },
            INNERTUBE_CONTEXT_CLIENT_NAME: 1,
            INNERTUBE_CLIENT_VERSION: '2.20260101.00.00',
            INNERTUBE_CLIENT_NAME: 'WEB',
            DATASYNC_ID: 'abc||',
            SESSION_INDEX: 0,
            LOGGED_IN: true,
          })[key],
      }),
      fetchImpl: async (url, init) => {
        const headers = init?.headers as Record<string, string>;
        captured.url = String(url);
        captured.body = JSON.parse(String(init?.body));
        captured.authorization = headers.authorization;
        return new Response(JSON.stringify({ contents: {} }), { status: 200 });
      },
    });
    await session.subscriptionPage();
    expect(captured.body.browseId).toBe('FEchannels');
    expect(captured.body.context.client.hl).toBe('en');
    expect(captured.url).toContain('key=testkey');
    expect(captured.authorization).toContain('SAPISIDHASH 1700000000_');
    expect(captured.authorization).toContain('_u');
  });

  it('reads channel pages, lockup videos, watch progress, and history sections', () => {
    const subs = parseSubscriptionPage({
      contents: {
        twoColumnBrowseResultsRenderer: {
          tabs: [
            {
              tabRenderer: {
                content: {
                  sectionListRenderer: {
                    contents: [
                      {
                        itemSectionRenderer: {
                          contents: [
                            {
                              shelfRenderer: {
                                content: {
                                  expandedShelfContentsRenderer: {
                                    items: [
                                      {
                                        channelRenderer: {
                                          channelId: 'UCabcdefghijklmnopqrstuv',
                                          title: { simpleText: 'Example' },
                                          thumbnail: { thumbnails: [{ url: '//yt3.ggpht.com/a.jpg', width: 88 }] },
                                          subscribeButton: { subscribeButtonRenderer: { unsubscribeEndpoint: { params: 'UNSUB' } } },
                                        },
                                      },
                                    ],
                                  },
                                },
                              },
                            },
                            { continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: 'NEXT' } } } },
                          ],
                        },
                      },
                    ],
                  },
                },
              },
            },
          ],
        },
      },
    });
    expect(subs.channels).toEqual([
      {
        channelId: 'UCabcdefghijklmnopqrstuv',
        name: 'Example',
        avatarUrl: 'https://yt3.ggpht.com/a.jpg',
        unsubscribeParams: 'UNSUB',
        subscribeParams: undefined,
      },
    ]);
    expect(subs.continuation).toBe('NEXT');

    const lockup = {
      contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
      contentId: 'lockupvideo',
      metadata: {
        lockupMetadataViewModel: {
          title: { content: 'Lockup title' },
          metadata: {
            contentMetadataViewModel: {
              metadataRows: [{ metadataParts: [{ text: { content: '2 days ago' } }] }],
            },
          },
        },
      },
      contentImage: {
        thumbnailViewModel: {
          image: { sources: [{ url: 'https://i.ytimg.com/vi/lockupvideo/hqdefault.jpg', width: 240 }] },
          overlays: [
            {
              thumbnailBottomOverlayViewModel: {
                progressBar: { thumbnailOverlayProgressBarViewModel: { startPercent: 42 } },
              },
            },
          ],
        },
      },
    };
    const uploads = parseUploadsPage(
      {
        contents: [
          { richItemRenderer: { content: { lockupViewModel: lockup } } },
          {
            lockupViewModel: {
              contentType: 'LOCKUP_CONTENT_TYPE_PLAYLIST',
              contentId: 'PLnotavideo',
              metadata: { lockupMetadataViewModel: { title: { content: 'A list' } } },
            },
          },
          {
            videoRenderer: {
              videoId: 'classicvid1',
              title: { runs: [{ text: 'Classic' }] },
              publishedTimeText: { simpleText: '1 day ago' },
              thumbnailOverlays: [{ thumbnailOverlayResumePlaybackRenderer: { percentDurationWatched: 100 } }],
            },
          },
        ],
      },
      NOW,
    );
    expect(uploads.videos.map((video) => video.videoId).sort()).toEqual(['classicvid1', 'lockupvideo']);
    expect(uploads.videos.find((video) => video.videoId === 'lockupvideo')).toMatchObject({ title: 'Lockup title', percentWatched: 42, publishedText: '2 days ago' });
    expect(uploads.videos.find((video) => video.videoId === 'classicvid1')?.percentWatched).toBe(100);

    const history = parseHistoryPage(
      {
        contents: {
          sectionListRenderer: {
            contents: [
              {
                itemSectionRenderer: {
                  header: { itemSectionHeaderRenderer: { title: { simpleText: 'Today' } } },
                  contents: [
                    {
                      videoRenderer: {
                        videoId: 'historyvid1',
                        title: { simpleText: 'Hello' },
                        ownerText: { runs: [{ text: 'Ace', navigationEndpoint: { browseEndpoint: { browseId: 'UCabcdefghijklmnopqrstuv' } } }] },
                      },
                    },
                  ],
                },
              },
            ],
          },
        },
      },
      NOW,
    );
    expect(history.entries[0]).toMatchObject({
      videoId: 'historyvid1',
      channelId: 'UCabcdefghijklmnopqrstuv',
      channelName: 'Ace',
      sectionLabel: 'Today',
      watchedAt: NOW,
    });
    expect(parseHistoryPage({ message: 'Watch history is paused' }, NOW).historyPaused).toBe(true);
  });

  it('parses relative dates and history section labels', () => {
    expect(parseRelativeTime('3 hours ago', NOW)).toBe(NOW - 3 * 3_600_000);
    expect(parseRelativeTime('Streamed 2 days ago', NOW)).toBe(NOW - 2 * 86_400_000);
    expect(parseHistoryHeader('Yesterday', NOW)).toBe(NOW - 86_400_000);
    const friday = new Date(parseHistoryHeader('Friday', NOW) ?? 0);
    expect(friday.getDay()).toBe(5);
    const march = new Date(parseHistoryHeader('Mar 8, 2024', NOW) ?? 0);
    expect(march.getFullYear()).toBe(2024);
    expect(march.getMonth()).toBe(2);
    expect(march.getDate()).toBe(8);
    const futureMonth = new Date(parseHistoryHeader('Dec 20', NOW) ?? 0);
    expect(futureMonth.getFullYear()).toBe(2025);
  });

  it('exports csv without breaking on commas, quotes, or formulas', () => {
    const csv = toCsv([
      {
        channelId: 'UCabcdefghijklmnopqrstuv',
        name: 'Say "hi", friend',
        url: 'https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv',
        watched: 1,
        wouldWatch: 2,
        skipped: 3,
        unknown: 0,
        skipPercent: '50%',
        latestUpload: '2 days ago',
        whitelisted: false,
        status: '=cmd',
      },
    ]);
    expect(csv.split('\n')[0]).toBe('channelId,name,url,watched,wouldWatch,skipped,unknown,skipPercent,latestUpload,whitelisted,status');
    expect(csv).toContain('"Say ""hi"", friend"');
    expect(csv).toContain("'=cmd");
    expect(sanitizeSettings({ lookback: 99, minSkipPercent: -4, query: 'ok' }).lookback).toBe(50);
    expect(sanitizeSettings({ lookback: 3 }).lookback).toBe(10);
  });
});

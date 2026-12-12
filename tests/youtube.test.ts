import { describe, expect, it } from 'vitest';
import { buildAuthorizationHeader, parseDataSyncId, readCookie, resolveUserSessionId } from '../src/core/youtube/auth';
import { createPageSession } from '../src/core/youtube/session';
import { parseHistoryPage, parseSubscriptionPage, parseUploadsPage } from '../src/core/youtube/parse';
import { parseHistoryHeader, parseRelativeLabel, parseRelativeTime } from '../src/core/time';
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
    expect(parseRelativeTime('3 weeks ago', NOW)).toBe(NOW - 21 * 86_400_000);
    expect(parseRelativeTime('Streamed 1 month ago', NOW)).toBe(NOW - 30 * 86_400_000);
    expect(parseRelativeTime('Streamed 2 days ago', NOW)).toBe(NOW - 2 * 86_400_000);
    expect(parseRelativeTime('4d ago', NOW)).toBe(NOW - 4 * 86_400_000);
    expect(parseRelativeTime('2w ago', NOW)).toBe(NOW - 14 * 86_400_000);
    expect(parseRelativeTime('1mo ago', NOW)).toBe(NOW - 30 * 86_400_000);
    expect(parseRelativeTime('13y ago', NOW)).toBe(NOW - 13 * 365 * 86_400_000);
    expect(parseRelativeTime('45m ago', NOW)).toBe(NOW - 45 * 60_000);
    expect(parseRelativeLabel('4d ago', NOW)?.display).toBe('4 days ago');
    expect(parseRelativeLabel('1mo ago', NOW)?.display).toBe('1 month ago');
    expect(parseRelativeLabel('4 days ago', NOW)?.display).toBe('4 days ago');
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

  it('reads abbreviated channel-grid dates and history lockup channel names', () => {
    const uploads = parseUploadsPage(
      {
        contents: [
          {
            richItemRenderer: {
              content: {
                lockupViewModel: {
                  contentId: 'lockupvideo',
                  contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
                  metadata: {
                    lockupMetadataViewModel: {
                      title: { content: 'Stealth is so much weirder than I thought...' },
                      metadata: {
                        contentMetadataViewModel: {
                          metadataRows: [
                            {
                              metadataParts: [
                                { text: { content: '7.9M' }, accessibilityLabel: '7.9 million views' },
                                { text: { content: '4d ago' }, accessibilityLabel: '4 days ago' },
                              ],
                            },
                          ],
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          {
            videoRenderer: {
              videoId: 'oldvideo13y',
              title: { simpleText: 'An older one' },
              publishedTimeText: { simpleText: '13y ago' },
              ownerText: {
                runs: [
                  {
                    text: 'Computerphile',
                    navigationEndpoint: { browseEndpoint: { browseId: 'UC9-y-6csu5WGm29I7JjWpNA' } },
                  },
                ],
              },
            },
          },
          {
            gridVideoRenderer: {
              videoId: 'gridvideo01',
              title: { runs: [{ text: 'Grid upload' }] },
              publishedTimeText: { simpleText: 'Streamed 1 month ago' },
            },
          },
        ],
      },
      NOW,
    );
    const lockup = uploads.videos.find((video) => video.videoId === 'lockupvideo');
    expect(lockup?.publishedText).toBe('4 days ago');
    expect(lockup?.publishedAt).toBe(NOW - 4 * 86_400_000);
    const classic = uploads.videos.find((video) => video.videoId === 'oldvideo13y');
    expect(classic?.publishedText).toBe('13 years ago');
    expect(classic?.publishedAt).toBe(NOW - 13 * 365 * 86_400_000);
    expect(classic?.channelName).toBe('Computerphile');
    expect(uploads.videos.find((video) => video.videoId === 'gridvideo01')?.publishedText).toBe('Streamed 1 month ago');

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
                      lockupViewModel: {
                        contentId: 'historyvid1',
                        contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
                        metadata: {
                          lockupMetadataViewModel: {
                            title: { content: 'Characters, Symbols and the Unicode Miracle' },
                            image: {
                              decoratedAvatarViewModel: {
                                avatar: {
                                  avatarViewModel: {
                                    image: { sources: [{ url: 'https://yt3.ggpht.com/computerphile.jpg', width: 68 }] },
                                  },
                                },
                                rendererContext: {
                                  accessibilityContext: { label: 'Computerphile' },
                                  commandContext: {
                                    onTap: {
                                      innertubeCommand: {
                                        browseEndpoint: { browseId: 'UC9-y-6csu5WGm29I7JjWpNA' },
                                      },
                                    },
                                  },
                                },
                              },
                            },
                            metadata: {
                              contentMetadataViewModel: {
                                metadataRows: [
                                  {
                                    metadataParts: [
                                      { text: { content: '2w ago' }, accessibilityLabel: '2 weeks ago' },
                                    ],
                                  },
                                ],
                              },
                            },
                          },
                        },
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
      title: 'Characters, Symbols and the Unicode Miracle',
      channelId: 'UC9-y-6csu5WGm29I7JjWpNA',
      channelName: 'Computerphile',
      channelAvatarUrl: 'https://yt3.ggpht.com/computerphile.jpg',
    });
    expect(history.entries[0].sectionLabel).toBe('Today');
  });

  it('uses the history byline for the channel name, not the video accessibility label', () => {
    const title = "Microsoft's ASP.net vulnerability: NemesiIS";
    const accessibility = `${title} - Computerphile 20 minutes`;
    const channelId = 'UC9-y-6csu5WGm29I7JjWpNA';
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
                      lockupViewModel: {
                        contentId: 'nemesiisvid',
                        contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
                        rendererContext: {
                          accessibilityContext: { label: accessibility },
                          commandContext: {
                            onTap: { innertubeCommand: { watchEndpoint: { videoId: 'nemesiisvid' } } },
                          },
                        },
                        metadata: {
                          lockupMetadataViewModel: {
                            title: { content: title },
                            metadata: {
                              contentMetadataViewModel: {
                                metadataRows: [
                                  {
                                    metadataParts: [
                                      {
                                        text: { content: 'Computerphile' },
                                        navigationEndpoint: { browseEndpoint: { browseId: channelId } },
                                      },
                                    ],
                                  },
                                  {
                                    metadataParts: [{ text: { content: '8y ago' }, accessibilityLabel: '8 years ago' }],
                                  },
                                ],
                              },
                            },
                          },
                        },
                      },
                    },
                    {
                      videoRenderer: {
                        videoId: 'nemesiisvr1',
                        title: {
                          simpleText: title,
                          accessibility: { accessibilityData: { label: accessibility } },
                        },
                        longBylineText: { simpleText: 'Computerphile' },
                        shortBylineText: { simpleText: 'Computerphile' },
                        ownerText: {
                          runs: [{ text: 'Computerphile', navigationEndpoint: { browseEndpoint: { browseId: channelId } } }],
                        },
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
    expect(history.entries.map((entry) => entry.channelName)).toEqual(['Computerphile', 'Computerphile']);
    expect(history.entries.every((entry) => entry.channelId === channelId)).toBe(true);
    expect(history.entries.every((entry) => !entry.channelName?.includes('20 minutes'))).toBe(true);
    expect(history.entries.every((entry) => entry.channelName !== accessibility)).toBe(true);
  });

  it('reads the channel name from a metadata row when the browse id is only on the avatar', () => {
    const title = "Microsoft's ASP.net vulnerability: NemesiIS";
    const channelId = 'UC9-y-6csu5WGm29I7JjWpNA';
    const history = parseHistoryPage(
      {
        contents: {
          sectionListRenderer: {
            contents: [
              {
                itemSectionRenderer: {
                  contents: [
                    {
                      lockupViewModel: {
                        contentId: 'siblingname',
                        contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
                        rendererContext: {
                          accessibilityContext: { label: `${title} - Computerphile 20 minutes` },
                          commandContext: { onTap: { innertubeCommand: { watchEndpoint: { videoId: 'siblingname' } } } },
                        },
                        metadata: {
                          lockupMetadataViewModel: {
                            title: { content: title },
                            image: {
                              decoratedAvatarViewModel: {
                                rendererContext: {
                                  commandContext: {
                                    onTap: { innertubeCommand: { browseEndpoint: { browseId: channelId } } },
                                  },
                                },
                              },
                            },
                            metadata: {
                              contentMetadataViewModel: {
                                metadataRows: [
                                  { metadataParts: [{ text: { content: 'Computerphile' } }] },
                                  { metadataParts: [{ text: { content: '12h ago' }, accessibilityLabel: '12 hours ago' }] },
                                ],
                              },
                            },
                          },
                        },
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
    expect(history.entries[0]?.channelId).toBe(channelId);
    expect(history.entries[0]?.channelName).toBe('Computerphile');
    expect(history.entries[0]?.channelName).not.toMatch(/^UC/);
  });
});

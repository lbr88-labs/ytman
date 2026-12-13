# ytman

ytman is a YouTube Manager that runs inside the browser session you are already signed in with. It does not use Google Takeout, an external server, or a separate OAuth app. The first two tools are:

- **Subscriptions** — scan every channel you subscribe to, compare recent uploads with your watch history, and bulk-unsubscribe from the ones you keep skipping.
- **Discover** — recommend channels you are not subscribed to, scored from recent watches so an old binge does not float to the top.

Both tools share one InnerTube client, one local cache, and one shell. New tools can be added as another tab without changing those layers.

## How the numbers work

Recent uploads are fetched from the channel’s Videos tab (up to 50, so the lookback slider can move from 10 to 50 without another request). A video in that window is:

- **Watched** if it appears in the scanned watch history, or YouTube reports playback progress on it.
- **Would watch** if you marked it “Would have watched”. That means it never really reached your feed. It is not a skip.
- **Skipped** only when the history scan is complete enough to say you did not watch it.
- **Unknown** when history is paused, not scanned yet, or does not go back far enough to cover that upload. Unknown videos are left out of the skip rate.

The line on each channel looks like `Watched: 2 · Would watch: 4 · Skipped: 14`. Skip rate is skipped ÷ (watched + would watch + skipped). A channel is suggested when it meets both the minimum skip count and the minimum skip rate. **Keep** protects a channel from “Select all matching” and from bulk unsubscribe.

Watch times come from YouTube history section labels (Today, Yesterday, weekdays, dates), so they are day-level estimates. The coverage line tells you how far the scan reached and how the videos fall into recency buckets.

Discover ignores watches outside the recency window (30, 60, 90, 180, or 365 days; default 90). Inside the window each unique video is weighted with a half-life (default 30 days): a watch today counts as 1, a watch one half-life ago counts as 0.5. Rewatches of the same video do not add a second unique view. Subscribed channels and dismissed channels stay out of the list.

## Privacy

Subscriptions, history, would-watch marks, keeps, and dismissals stay in this browser (IndexedDB, with localStorage only as a fallback). Requests go only to `youtube.com` / `m.youtube.com`, using the same signed-in InnerTube calls the site uses. The userscript and the extension do not share storage; they are separate installs.

## Project layout

```
src/core/youtube     signed-in InnerTube session (auth, browse, subscribe)
src/core/storage     IndexedDB / localStorage / in-memory drivers
src/core/scoring     skip stats, would-watch, recency recommendations
src/core/queue       throttled one-at-a-time bulk actions
src/features         one folder per tool (sub-cleaner, sub-recommendations)
src/ui               shell, styles, dialogs
src/entries          userscript and extension entry points
```

To add a tool, implement a `YtmanTool` (see `src/app/host.ts`) and append it to the list in `src/features/tools.ts`. The shell picks up the new tab. The tool receives the session, the repository, the scan service, and local marks.

## Develop

Requires Node.js 20 or newer.

```bash
npm install
npm test
npm run typecheck
npm run build
```

`npm run build` writes:

- `dist/ytman.user.js` — unminified userscript
- `dist/extension/` — unpacked Manifest V3 extension

## Install the userscript

The script matches only `https://www.youtube.com/*` and `https://m.youtube.com/*`. Grants are `GM_registerMenuCommand` (the manager menu item) and `unsafeWindow` (to read YouTube’s page config when the manager sandboxes the script). Storage is IndexedDB. No `GM_xmlhttpRequest` and no remote code.

Build first, then install `dist/ytman.user.js`.

### Desktop

1. Install [Tampermonkey](https://www.tampermonkey.net/) or [Violentmonkey](https://violentmonkey.github.io/).
2. Open `dist/ytman.user.js` (or drag the file onto the manager’s dashboard) and confirm the install.
3. Open YouTube while signed in and reload the tab.
4. Use the **ytman** button at the lower right, or the userscript menu command **Open ytman**.

### Phone and tablet

The same file is the mobile install. The button sits above YouTube’s bottom bar, and the dashboard is a full-screen sheet with large tap targets.

- **Firefox for Android:** install the browser, then Violentmonkey, then open the `ytman.user.js` file from the extension and add it. Visit `m.youtube.com` or `www.youtube.com` while signed in.
- **Safari on iPhone, iPad, or Mac:** install the [Userscripts](https://apps.apple.com/app/userscripts/id1463298887) app, enable the extension for YouTube, and import `ytman.user.js`. The in-page **ytman** button opens the dashboard. A menu command appears when the app supports it.
- **Kiwi or another Chromium browser that allows extensions:** Tampermonkey plus this userscript, or the unpacked extension below if that browser can load one.

Chrome on Android cannot load extensions. Use Firefox or Safari there.

Reload YouTube after installing or updating the script. If the button disappears after an in-app navigation, it puts itself back.

## Install the extension

Chromium 111 or newer (Chrome, Edge, Brave, Arc, and similar).

1. `npm run build`
2. Open `chrome://extensions`.
3. Turn on **Developer mode**.
4. **Load unpacked** and choose the `dist/extension` folder.
5. Pin **ytman** if you want it in the toolbar.
6. Click the icon. It opens a full-tab dashboard, not a popup.

The dashboard talks to a YouTube tab so requests stay same-origin and signed in. If no YouTube tab is open, the extension opens `https://www.youtube.com` in the background. After you install or update the extension, reload any YouTube tab that was already open.

Permissions are only `tabs`, `scripting`, and host access to `www.youtube.com` and `m.youtube.com`.

## Using it

1. Open ytman and choose **Scan subscriptions**. The scan loads your channel list, then watch history (default 2,000 videos, adjustable), then each channel’s recent uploads. It pauses between requests. **Pause** keeps the checkpoint. Closing the userscript overlay does not stop a running scan; the button shows progress. Closing the extension tab stops the scan, and **Resume scan** continues from the checkpoint.
2. On **Subscriptions**, set the lookback (10–50), the skip threshold, and the sort. Filter with Suggested, All, 0 watched, Inactive, or Kept. Search by name.
3. Expand a channel (**Recent videos**) to see the thumbnail, title, date, watched state, and a link. On an unwatched video, **Would have watched** removes it from the skip count immediately and can change whether the channel is suggested and where it sorts.
4. **Keep** a channel you do not want in a bulk unsubscribe. Select channels, or **Select all matching** (kept channels stay unselected). **Unsubscribe selected** asks you to confirm the exact list, then unsubscribes one channel at a time with a stop button and a per-channel log. Export CSV or JSON before or after, including a download of the unsubscribe result.
5. On **Discover**, set the recency window, the minimum number of recent videos (default 3), and the half-life. **Subscribe** is one click. **Subscribe selected** confirms, then subscribes through the same throttled queue. **Dismiss** hides a channel until you show dismissed items and restore it.

History must be enabled on the YouTube account. If it is paused, ytman says so and does not treat missing videos as skips.

## Limits

- The Videos tab is what gets scanned. Shorts-only shelves are not a separate pass.
- A full pass over 1,000 subscriptions is hundreds of requests. Leave the delay at the default or higher if YouTube starts rate-limiting. Failures are kept per channel and retried once at the end of the upload pass.
- Watch timestamps are only as precise as YouTube’s history headings.
- Bulk unsubscribe really unsubscribes. Export a CSV first if you want a list you can re-subscribe from later.
- This is not affiliated with YouTube or Google. It automates the same subscribe buttons available in your account.

## License

MIT. Copyright (c) 2026 lbr88-labs.

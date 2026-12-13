import './chrome';
import type { SessionCall, SessionResult } from './protocol';

async function ping(tabId: number): Promise<boolean> {
  try {
    const response = (await chrome.tabs.sendMessage(tabId, { target: 'ytman-content', call: { op: 'ping' } })) as SessionResult | undefined;
    return Boolean(response?.ok);
  } catch {
    return false;
  }
}

async function inject(tabId: number): Promise<void> {
  await chrome.scripting.executeScript({ target: { tabId }, files: ['bridge.js'], world: 'MAIN' });
  await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
}

function waitUntilComplete(tabId: number): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      chrome.tabs.onUpdated.removeListener(listener);
      resolve();
    };
    const timer = setTimeout(finish, 20000);
    const listener = (id: number, info: { status?: string }) => {
      if (id === tabId && info.status === 'complete') {
        clearTimeout(timer);
        finish();
      }
    };
    chrome.tabs.onUpdated.addListener(listener);
    void chrome.tabs.get(tabId).then((tab) => {
      if (tab.status === 'complete') {
        clearTimeout(timer);
        finish();
      }
    });
  });
}

async function ensureYouTubeTab(): Promise<number> {
  const tabs = await chrome.tabs.query({ url: ['https://www.youtube.com/*', 'https://m.youtube.com/*'] });
  for (const tab of tabs) {
    if (tab.id != null && (await ping(tab.id))) return tab.id;
  }
  for (const tab of tabs) {
    if (tab.id == null) continue;
    try {
      await inject(tab.id);
    } catch {
      continue;
    }
    if (await ping(tab.id)) return tab.id;
  }
  const created = await chrome.tabs.create({ url: 'https://www.youtube.com/', active: false });
  if (created.id == null) throw new Error('Could not open a YouTube tab.');
  await waitUntilComplete(created.id);
  try {
    await inject(created.id);
  } catch {
    /* The manifest content script may already be there. */
  }
  const start = Date.now();
  while (Date.now() - start < 15000) {
    if (await ping(created.id)) return created.id;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error('Open youtube.com, sign in, and reload that tab so ytman can use the session.');
}

async function openDashboard(): Promise<void> {
  const url = chrome.runtime.getURL('dashboard.html');
  const existing = await chrome.tabs.query({ url });
  if (existing[0]?.id != null) {
    await chrome.tabs.update(existing[0].id, { active: true });
    return;
  }
  await chrome.tabs.create({ url });
}

chrome.action.onClicked.addListener(() => {
  void openDashboard();
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.target !== 'ytman-background' || message.action !== 'call' || !message.call) return;
  void (async () => {
    try {
      const tabId = await ensureYouTubeTab();
      const response = (await chrome.tabs.sendMessage(tabId, {
        target: 'ytman-content',
        call: message.call as SessionCall,
      })) as SessionResult;
      sendResponse(response ?? { ok: false, error: 'No response from the YouTube tab.' });
    } catch (error) {
      sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) } satisfies SessionResult);
    }
  })();
  return true;
});

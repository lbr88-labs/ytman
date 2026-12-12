export {};

export interface ChromeTab {
  id?: number;
  status?: string;
  windowId?: number;
}

export interface ChromeMessage {
  target?: string;
  action?: string;
  call?: { op: string; [key: string]: unknown };
}

declare global {
  const chrome: {
    runtime: {
      getURL(path: string): string;
      sendMessage(message: unknown): Promise<unknown>;
      onMessage: {
        addListener(
          callback: (
            message: ChromeMessage,
            sender: { tab?: ChromeTab },
            sendResponse: (response: unknown) => void,
          ) => boolean | void,
        ): void;
      };
    };
    action: {
      onClicked: { addListener(callback: () => void): void };
    };
    tabs: {
      create(properties: { url: string; active?: boolean }): Promise<ChromeTab>;
      query(info: { url?: string | string[] }): Promise<ChromeTab[]>;
      sendMessage(tabId: number, message: unknown): Promise<unknown>;
      update(tabId: number, properties: { active?: boolean }): Promise<unknown>;
      get(tabId: number): Promise<ChromeTab>;
      onUpdated: {
        addListener(callback: (tabId: number, info: { status?: string }) => void): void;
        removeListener(callback: (tabId: number, info: { status?: string }) => void): void;
      };
    };
    scripting: {
      executeScript(injection: { target: { tabId: number }; files: string[]; world?: 'MAIN' | 'ISOLATED' }): Promise<unknown>;
    };
  };
}

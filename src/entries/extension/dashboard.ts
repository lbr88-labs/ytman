import './chrome';
import { openStorage } from '../../core/storage/open';
import { startYtman } from '../../app/start';
import { createExtensionSession } from './extension-session';

const root = document.getElementById('ytman-root') ?? document.body;

void openStorage()
  .then((storage) =>
    startYtman({
      storage,
      session: createExtensionSession(),
      mode: 'page',
      root,
      showLauncher: false,
    }),
  )
  .catch((error: unknown) => {
    root.textContent = `ytman could not start: ${error instanceof Error ? error.message : String(error)}`;
  });

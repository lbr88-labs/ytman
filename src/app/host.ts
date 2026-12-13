import type { UserMarks } from './user-marks';
import type { ScanService } from './scan-service';
import type { YouTubeSession, YtmanSettings } from '../core/types';
import type { YtmanRepository } from '../core/storage/repository';

export interface ConfirmOptions {
  title: string;
  description: string;
  items?: string[];
  confirmLabel: string;
  danger?: boolean;
}

export interface ProgressDialog {
  setStatus(text: string): void;
  log(line: string, ok: boolean): void;
  finish(): void;
  addAction(label: string, onClick: () => void): void;
  onStop(callback: () => void): void;
}

export interface ToolHost {
  mode: 'overlay' | 'page';
  session: YouTubeSession;
  repo: YtmanRepository;
  scan: ScanService;
  marks: UserMarks;
  getSettings(): YtmanSettings;
  updateSettings(patch: Partial<YtmanSettings>): void;
  confirm(options: ConfirmOptions): Promise<boolean>;
  notify(message: string, action?: { label: string; run: () => void }): void;
  exportFile(filename: string, contents: string, mime: string): void;
  progress(title: string): ProgressDialog;
  isBulkRunning(): boolean;
  setBulkRunning(running: boolean): void;
}

export interface YtmanTool {
  id: string;
  label: string;
  hint: string;
  mount(container: HTMLElement, host: ToolHost): () => void;
}

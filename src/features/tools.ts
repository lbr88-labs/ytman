import type { YtmanTool } from '../app/host';
import { subCleanerTool } from './sub-cleaner/tool';
import { subRecommendationsTool } from './sub-recommendations/tool';

/**
 * Tools shown in the ytman shell. Add a new YouTube tool by appending a
 * YtmanTool here; the shell, storage, and InnerTube session stay as they are.
 */
export const tools: YtmanTool[] = [subCleanerTool, subRecommendationsTool];

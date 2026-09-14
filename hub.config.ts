import type { HubModule } from './src/modules/types';
import { videoKbModule } from './src/modules/video-kb';

/**
 * Modules the hub loads, in order. Add a new module by dropping a
 * `src/modules/<name>/index.ts` exporting a `HubModule` (see
 * `src/modules/types.ts`) and listing it here.
 */
export const modules: HubModule[] = [videoKbModule];

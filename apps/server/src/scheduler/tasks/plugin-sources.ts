import { errorMessage } from '@bastion-mcp/core';
import { syncPluginSource } from '../../adapters/plugin-sync';
import type { TaskFn } from '../types';

/** `plugin-sources:sync` (25.2): every tracked plugin source is read again; one failing source skips no other. */
export const pluginSourceSync: TaskFn = async ({ infra }) => {
  const sources = (await infra.repos.pluginSources.list()).filter((s) => s.tracked);
  let failed = 0;
  for (const source of sources) {
    try {
      const result = await syncPluginSource(infra, source.id);
      if (result.errors.length > 0) failed += 1;
    } catch (error) {
      failed += 1;
      infra.logger.warn(
        { sourceId: source.id, err: errorMessage(error) },
        'plugin source sync failed',
      );
    }
  }
  return { sources: sources.length, failed };
};

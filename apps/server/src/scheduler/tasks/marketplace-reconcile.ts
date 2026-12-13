import { errorMessage } from '@bastion-mcp/core';
import type { TaskFn } from '../types';

/**
 * 25.4: a release is cut as soon as an item or a followed version changes; this is what makes that certain. The
 * latest release is compared with what the items resolve to now (`publish` creates nothing when they match), so a
 * publication lost to a failed insert or a crash is made up without another edit.
 */
export const marketplaceReconcile: TaskFn = async ({ infra, deps, enqueue }) => {
  if (!deps.publishMarketplace) return { skipped: 'no release callback' };
  const marketplaces = await infra.db.prisma.marketplace.findMany({
    // A marketplace that never had an item has nothing to release.
    where: { OR: [{ marketplaceItems: { some: {} } }, { marketplaceReleases: { some: {} } }] },
    select: { id: true },
  });
  let released = 0;
  let failed = 0;
  for (const { id } of marketplaces) {
    try {
      const { created } = await deps.publishMarketplace(id);
      if (!created) continue;
      released += 1;
      await enqueue('mirror:push', { marketplaceId: id });
    } catch (error) {
      failed += 1;
      infra.logger.warn({ marketplaceId: id, err: errorMessage(error) }, 'release failed');
    }
  }
  return { marketplaces: marketplaces.length, released, failed };
};

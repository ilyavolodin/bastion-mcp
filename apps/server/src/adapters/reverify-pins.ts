import type { Infra } from '../infra';
import type { UpstreamAccess } from './upstream-access';

/**
 * The daily pin re-verification (13.6): a live listing of one installation, which compares its tool definitions with
 * the pins on the way. It runs as the owner of a personal or service installation; a team one is listed as a member of
 * the team (managers first), any other as an admin.
 */
export const createPinReverifier =
  (infra: Infra, access: Pick<UpstreamAccess, 'listFresh'>) =>
  async (installationId: string): Promise<void> => {
    const { prisma } = infra.db;
    const installation = await prisma.installation.findUnique({
      where: { id: installationId },
      select: { ownerType: true, ownerId: true },
    });
    if (!installation) return;
    const principalId = await principalFor(prisma, installation);
    if (!principalId) throw new Error('nobody to list the installation as');
    const listed = await access.listFresh(installationId, principalId);
    if (listed.status !== 'ok') throw new Error(`the upstream could not be listed: ${listed.code}`);
  };

const principalFor = async (
  prisma: Infra['db']['prisma'],
  owner: { ownerType: string; ownerId: string },
): Promise<string | null> => {
  if (owner.ownerType === 'user' || owner.ownerType === 'service') return owner.ownerId;
  if (owner.ownerType === 'team') {
    const member = await prisma.teamMembership.findFirst({
      where: { teamId: owner.ownerId, user: { status: 'active' } },
      orderBy: { role: 'asc' },
      select: { userId: true },
    });
    if (member) return member.userId;
  }
  const admin = await prisma.user.findFirst({
    where: { orgRole: 'admin', status: 'active' },
    orderBy: { createdAt: 'asc' },
    select: { id: true },
  });
  return admin?.id ?? null;
};

/** Whether a listen request may watch a resource: Cedar decides the same way `resources/read` does (10.3). */
import { installationData } from '@bastion-mcp/router';
import type { BastionRequestContext } from '../context';
import type { OperationDeps } from './deps';
import { policyContextOf, resolveResourceInstallation } from './support';

export type CanReadUri = (
  rc: BastionRequestContext,
  uri: string,
) => Promise<{ ok: true; installationId: string } | { ok: false }>;

export const createCanReadUri =
  (
    deps: Pick<OperationDeps, 'seenUris' | 'profiles' | 'policy' | 'toPolicyPrincipal' | 'clock'>,
  ): CanReadUri =>
  async (rc, uri) => {
    const routed = await resolveResourceInstallation(
      rc.resolved.endpoint.uriIndex,
      rc.resolved.installations,
      uri,
      {
        store: deps.seenUris,
        principalId: rc.principal.id,
        endpointId: rc.resolved.endpoint.endpointId,
      },
    );
    if (!routed) return { ok: false };
    const { installation } = routed;
    const profile = deps.profiles ? await deps.profiles.profile(rc.principal) : {};
    const decision = deps.policy.current().authorize({
      principal: deps.toPolicyPrincipal(rc.principal, profile),
      action: 'readResource',
      resource: {
        type: 'Resource',
        installation: installationData(installation),
        uri: routed.target.upstreamUri,
      },
      context: policyContextOf(
        { principal: rc.principal, ip: rc.ip, path: rc.path, clientInfo: undefined },
        deps.clock.now(),
      ),
    });
    return decision.decision === 'allow'
      ? { ok: true, installationId: installation.id }
      : { ok: false };
  };

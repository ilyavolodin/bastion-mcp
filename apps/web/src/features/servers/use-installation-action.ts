import { useNavigate } from '@tanstack/react-router';
import { toast } from 'sonner';
import { useConnectInstallation } from '@/api/hooks';
import type { InstallationView } from '@/api/views/servers';
import { installationAction } from '@/lib/format';
import { safeHref } from '@/lib/safe-url';

/** The upstream sign-in opens in its own tab; the API sends that tab back to `returnTo` when it is done. */
export const openAuthorization = (url: string): boolean => {
  const target = safeHref(url);
  if (!target) {
    toast.error('The sign-in address is not a web address.');
    return false;
  }
  // With `noopener` in the features `window.open` always returns null: open a blank tab, cut it off, then send it.
  const tab = window.open('about:blank', '_blank');
  if (!tab) {
    toast.error('Your browser blocked the sign-in tab.', {
      action: { label: 'Open sign-in', onClick: () => window.location.assign(target) },
    });
    return false;
  }
  tab.opener = null;
  tab.location.replace(target);
  return true;
};

/** Runs the one next action of an installation that is not ready (Home tiles, setup banner, detail). */
export function useInstallationAction() {
  const connect = useConnectInstallation();
  const navigate = useNavigate();
  const run = (inst: Pick<InstallationView, 'id' | 'status' | 'authMode' | 'displayName'>) => {
    const action = installationAction(inst);
    if (!action) return;
    if (action.kind === 'connect' || action.kind === 'reconnect') {
      connect.mutate(
        { id: inst.id, returnTo: `/servers/${inst.id}?tab=connection` },
        { onSuccess: (res) => openAuthorization(res.authorizationUrl) },
      );
      return;
    }
    void navigate({
      to: `/servers/${inst.id}`,
      search: { tab: action.kind === 'secret' ? 'connection' : 'logs' },
    } as never);
  };
  return { run, pending: connect.isPending };
}

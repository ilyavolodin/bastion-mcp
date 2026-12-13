import { errorMessage } from '@bastion-mcp/core';
import type { ConfigMessage } from '../adapters/config-watch';
import type { TaskName } from './tasks';
import type { EnqueueOptions } from './types';

type Enqueue = (task: TaskName, payload: object, options: EnqueueOptions) => Promise<unknown>;

/**
 * Auto-install triggers (11.5): a committed change to a user (provisioned, joined a team or group) or to a policy
 * queues the matching job at once. The nightly reconciliation remains the recovery for anything missed.
 */
export const autoInstallTriggers =
  (enqueue: Enqueue, onError: (message: string) => void = () => undefined) =>
  (event: ConfigMessage): void => {
    const queue = (task: TaskName, payload: object, jobKey: string): void => {
      enqueue(task, payload, { jobKey }).catch((error) => onError(errorMessage(error)));
    };
    if (event.scope === 'user' && event.id) {
      queue('auto-install:user', { userId: event.id }, `auto-install-user:${event.id}`);
    } else if (event.topic === 'auto_install') {
      queue('auto-install:reconcile', {}, 'auto-install-reconcile');
    }
  };

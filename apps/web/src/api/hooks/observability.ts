import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import * as React from 'react';
import { api, fetchAll, fetchPages } from '../client';
import { POLL_SANDBOXES_MS, STALE_LOOKUP_MS } from '../timing';
import {
  BUCKET_MS,
  bucketFor,
  type CallFilters,
  type CallSeries,
  callsQuery,
  type DriftDecision,
  driftViews,
  findingViews,
  guardTotals,
  latencyPoints,
  RANGE_MS,
  rangeWindow,
  type StatsRange,
  sandboxSeries,
  scopedFilters,
  seriesFromCalls,
  seriesFromStats,
  totalsByGroup,
} from '../views/observability';
import { keys, useApiMutation } from './base';
import { fetchTeamNames, orEmpty, orNoNames } from './lookups';
import { useViewer } from './session';

/** Names of people, teams and installations, read through the typed lists (generated fields only). */
export const useNames = (enabled = true) =>
  useQuery({
    queryKey: [...keys.stats, 'names'],
    enabled,
    staleTime: STALE_LOOKUP_MS,
    queryFn: async ({ signal }) => {
      const [users, teams, installations] = await Promise.all([
        orEmpty(fetchAll('/users', undefined, undefined, signal)),
        orNoNames(fetchTeamNames(signal)),
        orEmpty(fetchAll('/installations', undefined, undefined, signal)),
      ]);
      return {
        users: new Map(users.map((u) => [u.id, u.displayName])),
        teams,
        installations: new Map(installations.map((i) => [i.id, i.displayName])),
      };
    },
  });

// --- calls ------------------------------------------------------------------------------------------------------

export const useCalls = (filters: CallFilters) => {
  const viewer = useViewer();
  const scoped = viewer ? scopedFilters(viewer, filters) : filters;
  return useInfiniteQuery({
    queryKey: [...keys.calls, scoped],
    enabled: Boolean(viewer),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      api.get('/calls', {
        query: { ...callsQuery(scoped, Date.now()), limit: 50, cursor: pageParam },
        signal,
      }),
    getNextPageParam: (last) => last.nextCursor,
  });
};

export const useCall = (id: string | null) =>
  useQuery({
    queryKey: [...keys.calls, 'detail', id],
    enabled: Boolean(id),
    queryFn: ({ signal }) => api.get(`/calls/${id ?? ''}`, { signal }),
  });

// --- statistics -------------------------------------------------------------------------------------------------

/** `org` and `team` read the rollups; `person` and `me` read the call log of one person. */
export type StatsScope = {
  scope?: 'org' | 'team' | 'person' | 'me';
  teamId?: string;
  /** The person of the `person` scope (Admin and Auditor). */
  userId?: string;
  installationId?: string;
};
type StatsArgs = { range: StatsRange } & StatsScope;
type SeriesArgs = StatsArgs & { filters?: Omit<CallFilters, 'range'> };

/** Pages of call rows a rows-based series reads (the rollups cannot filter by person or installation). */
const CALL_ROWS_PAGES = 10;
/** Pages of security findings read for the range. */
const FINDINGS_PAGES = 4;

const windowOf = (range: StatsRange) => {
  const to = Date.now();
  const bucket = bucketFor(range);
  return { bucket, from: to - RANGE_MS[range], to, step: BUCKET_MS[bucket] };
};

/**
 * Calls over time with a trend. The rollups cannot filter by installation or person, so those views are built from
 * call rows; org and team views come from `GET /stats/calls?groupBy=outcome`.
 */
export const useCallSeries = (args: SeriesArgs) => {
  const viewer = useViewer();
  return useQuery<CallSeries>({
    queryKey: [...keys.stats, 'calls', 'time', args, viewer?.id],
    enabled: Boolean(viewer),
    queryFn: async ({ signal }) => {
      const w = windowOf(args.range);
      const window = { from: w.from, to: w.to, step: w.step };
      const chosen = args.filters ?? {};
      const installationId = chosen.installationId ?? args.installationId;
      const rowsBased = args.scope === 'me' || installationId || chosen.item || chosen.outcome;
      if (rowsBased && viewer) {
        const filters = scopedFilters(viewer, {
          ...chosen,
          ...(installationId ? { installationId } : {}),
          ...(args.scope === 'me' && !chosen.user && !chosen.team ? { user: viewer.id } : {}),
        });
        const rows = await fetchPages(
          '/calls',
          { ...callsQuery(filters, w.to), from: new Date(w.from).toISOString() },
          CALL_ROWS_PAGES,
          signal,
        );
        return seriesFromCalls(rows.items, window, rows.complete);
      }
      // A chosen person or team takes the place of the scope's own.
      const chose = chosen.user || chosen.team;
      const team = chose ? chosen.team : args.scope === 'team' ? args.teamId : undefined;
      const person = chose ? chosen.user : args.scope === 'person' ? args.userId : undefined;
      const stats = await api.get('/stats/calls', {
        query: {
          groupBy: 'outcome',
          bucket: w.bucket,
          ...(team ? { team } : {}),
          ...(person ? { user: person } : {}),
          from: new Date(w.from).toISOString(),
          to: new Date(w.to).toISOString(),
        },
        signal,
      });
      return seriesFromStats(stats, window);
    },
  });
};

const rangeQuery = (range: StatsRange, team?: string, user?: string) => {
  const w = windowOf(range);
  return {
    bucket: w.bucket,
    from: new Date(w.from).toISOString(),
    to: new Date(w.to).toISOString(),
    ...(team ? { team } : {}),
    ...(user ? { user } : {}),
  };
};

/** Calls per server, per tool or per person over the range (`groupBy`); one person's when the scope is a person. */
export const useCallTotals = (args: StatsArgs, groupBy: 'installation' | 'item' | 'user') =>
  useQuery({
    queryKey: [...keys.stats, 'calls', groupBy, args],
    queryFn: ({ signal }) =>
      api
        .get('/stats/calls', {
          query: {
            groupBy,
            ...rangeQuery(
              args.range,
              args.scope === 'team' ? args.teamId : undefined,
              args.scope === 'person' ? args.userId : undefined,
            ),
          },
          signal,
        })
        .then(totalsByGroup),
  });

export const useLatency = (args: StatsArgs, enabled = true) =>
  useQuery({
    enabled,
    // The requests carry the range only: the scope would fetch the same answer again.
    queryKey: [...keys.stats, 'latency', args.range],
    queryFn: ({ signal }) =>
      api.get('/stats/latency', { query: rangeQuery(args.range), signal }).then(latencyPoints),
  });

export const useSandboxStats = (args: StatsArgs, enabled = true) =>
  useQuery({
    enabled,
    queryKey: [...keys.stats, 'sandboxes', args.range],
    queryFn: ({ signal }) =>
      api.get('/stats/sandboxes', { query: rangeQuery(args.range), signal }).then(sandboxSeries),
  });

/** The sandboxes and remote connections the platform holds right now; refreshed while the page is open. */
export const useSandboxes = (enabled = true) =>
  useQuery({
    enabled,
    queryKey: [...keys.stats, 'sandboxes-live'],
    refetchInterval: POLL_SANDBOXES_MS,
    queryFn: ({ signal }) =>
      api.get('/sandboxes', { query: { limit: 200 }, signal }).then((r) => r.items),
  });

export const useGuardStats = (args: { range: StatsRange }) =>
  useQuery({
    queryKey: [...keys.stats, 'guards', args],
    queryFn: ({ signal }) => api.get('/stats/guards', { query: rangeQuery(args.range), signal }),
    select: (stats) => ({ stats, totals: guardTotals(stats) }),
  });

// --- findings and drift ------------------------------------------------------------------------------------------

export const useFindings = (range: StatsRange) => {
  const names = useNames();
  const users = names.data?.users;
  const installations = names.data?.installations;
  return useQuery({
    queryKey: [...keys.stats, 'findings', range],
    queryFn: ({ signal }) => {
      const { from, to } = rangeWindow(range, Date.now());
      return fetchAll('/security/findings', { from, to }, FINDINGS_PAGES, signal);
    },
    // Names are joined on the way out, so their arrival does not read the findings again.
    select: React.useCallback(
      (rows: Awaited<ReturnType<typeof fetchAll<'/security/findings'>>>) =>
        findingViews(rows, {
          users: users ?? new Map(),
          installations: installations ?? new Map(),
        }),
      [users, installations],
    ),
  });
};

/** Open (or all) definition-drift reviews, with the server names joined in. */
export const useDriftReviews = (status: 'open' | 'all' = 'open', enabled = true) =>
  useQuery({
    queryKey: [...keys.drift, status],
    enabled,
    queryFn: async ({ signal }) => {
      const [rows, installations, entries] = await Promise.all([
        fetchAll('/drift-reviews', status === 'open' ? { status } : undefined, undefined, signal),
        orEmpty(fetchAll('/installations', undefined, undefined, signal)),
        orEmpty(fetchAll('/catalog', {}, undefined, signal)),
      ]);
      const entryRisk = new Map(entries.map((e) => [e.id, e.risk]));
      const catalogRisk = new Map(
        installations.flatMap((i) => {
          const risk = i.catalogEntryId ? entryRisk.get(i.catalogEntryId) : undefined;
          return risk ? [[i.id, risk] as const] : [];
        }),
      );
      return driftViews(
        rows,
        new Map(installations.map((i) => [i.id, i.displayName])),
        catalogRisk,
      );
    },
  });

export type BulkApproveResult = { approved: number; failed: { id: string; message: string }[] };

/**
 * Approves many definition changes one after the other (the API decides one review per call). A failure does not stop
 * the rest: the result lists what went through and what did not, and the queue refreshes once at the end.
 */
export const useApproveDriftMany = () =>
  useApiMutation(
    async (input: { ids: readonly string[]; note?: string }): Promise<BulkApproveResult> => {
      const result: BulkApproveResult = { approved: 0, failed: [] };
      for (const id of input.ids) {
        try {
          await api.post(`/drift-reviews/${id}/approve`, input.note ? { note: input.note } : {});
          result.approved += 1;
        } catch (e) {
          result.failed.push({ id, message: e instanceof Error ? e.message : String(e) });
        }
      }
      return result;
    },
    [keys.drift, keys.installations, [...keys.stats, 'findings']],
  );

/** Approves (optional note) or rejects (reason required, 13.6) a definition change. */
export const useDecideDrift = () =>
  useApiMutation(
    (input: DriftDecision) =>
      input.decision === 'approve'
        ? api.post(`/drift-reviews/${input.id}/approve`, input.body)
        : api.post(`/drift-reviews/${input.id}/reject`, input.body),
    [keys.drift, keys.installations, [...keys.stats, 'findings']],
  );

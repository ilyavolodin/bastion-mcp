/** Regression tests for the combined code review (review-fixes.md): MED-44, the CI and Turbo part. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repo = (path: string): string =>
  readFileSync(fileURLToPath(new URL(`../../../${path}`, import.meta.url)), 'utf8').replaceAll(
    '\r\n',
    '\n',
  );

/** The bodies of the `run:` steps, which a shell executes. */
const scripts = (workflow: string): string[] =>
  [...workflow.matchAll(/^( *)(?:- )?run: (\|\n(?:\1 {2,}.*\n|\n)*|.*\n)/gm)].map(
    (m) => m[2] ?? '',
  );

describe('MED-44 workflows and Turbo', () => {
  it('puts no workflow input into a shell script as text', () => {
    for (const script of scripts(repo('.github/workflows/weekly.yml'))) {
      expect(script).not.toMatch(/\$\{\{\s*inputs\./);
    }
  });

  it('installs the load harness before testing it', () => {
    const weekly = repo('.github/workflows/weekly.yml');
    expect(weekly.indexOf('pnpm install --ignore-workspace')).toBeLessThan(
      weekly.indexOf('vitest run --root packages/testkit/load'),
    );
  });

  it('declares no output that matrix legs would overwrite', () => {
    expect(repo('.github/workflows/release.yml')).not.toMatch(/\n {4}outputs:\n/);
  });

  it('lets BASTION_PERF_FACTOR through to the tests', () => {
    const { tasks } = JSON.parse(repo('turbo.json')) as {
      tasks: Record<string, { env?: string[] }>;
    };
    for (const name of ['test', 'test:perf', 'test:coverage']) {
      expect(tasks[name]?.env).toContain('BASTION_PERF_FACTOR');
    }
  });

  it('L4 makes a golden rewrite part of the cache key', () => {
    const { tasks } = JSON.parse(repo('turbo.json')) as {
      tasks: Record<string, { env?: string[] }>;
    };
    for (const name of ['test', 'test:coverage'])
      expect(tasks[name]?.env).toContain('UPDATE_GOLDEN');
  });
});

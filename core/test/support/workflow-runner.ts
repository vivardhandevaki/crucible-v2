// P4R-14B: a deliberately small GitHub Actions step runner for consumer tests.
//
// It executes a shipped workflow's steps as a GitHub runner would, so a broken
// step (U14: `github.event_path` expanding to '') cannot hide behind a test that
// calls `ci verify` directly. It supports exactly what the shipped workflows use
// and fails loudly on anything else:
//   - `run` steps under `bash --noprofile --norc -eo pipefail`, with GITHUB_OUTPUT,
//     GITHUB_EVENT_PATH, GITHUB_WORKSPACE, RUNNER_TEMP and friends set as env;
//   - `${{ github.* | steps.<id>.outputs.* | secrets.* }}` expressions only;
//     `github.event_path` and every other unknown context is an error;
//   - `actions/checkout` emulated with local git (repository/ref/path);
//   - `actions/setup-node` / `actions/setup-java` as no-ops (the test host's
//     toolchain is the runtime).

import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

interface WorkflowStep {
  id?: string;
  name?: string;
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
  env?: Record<string, unknown>;
  'working-directory'?: string;
}
interface WorkflowDoc {
  jobs: Record<string, { steps: WorkflowStep[] }>;
}

export interface StepRun {
  name: string;
  status: number | null;
  stdout: string;
  stderr: string;
}

export interface WorkflowRunOptions {
  /** Workflow file text (as the consumer installed it). */
  workflow: string;
  job: string;
  eventName: string;
  /** Exact JSON payload GitHub would write to GITHUB_EVENT_PATH. */
  eventPayload: unknown;
  /** github.repository (the target repository). */
  repository: string;
  /** github.sha (the event commit). */
  eventSha: string;
  /** Environment the consumer's other tests use (PATH, HOME, git identity, ...). */
  env: NodeJS.ProcessEnv;
  /** Map a checkout (repository, ref) to a local clone source path. */
  resolveCheckout: (repository: string, ref: string) => string;
  /** Empty directory used as GITHUB_WORKSPACE. */
  workspace: string;
}

export interface WorkflowRunResult {
  /** Result of the last executed step; the first failing step ends the run. */
  last: StepRun;
  steps: StepRun[];
  ok: boolean;
}

function exec(
  command: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (status) => resolvePromise({ status, stdout, stderr }));
  });
}

export async function runWorkflowJob(options: WorkflowRunOptions): Promise<WorkflowRunResult> {
  const doc = parseYaml(options.workflow) as WorkflowDoc;
  const job = doc.jobs[options.job];
  if (!job) throw new Error(`workflow has no job ${options.job}`);
  mkdirSync(options.workspace, { recursive: true });
  const temp = mkdtempSync(join(tmpdir(), 'crucible-runner-'));
  const eventPath = join(temp, 'event.json');
  writeFileSync(eventPath, JSON.stringify(options.eventPayload));

  const outputs: Record<string, Record<string, string>> = {};
  const github: Record<string, string> = {
    event_name: options.eventName,
    sha: options.eventSha,
    repository: options.repository,
    workspace: options.workspace,
  };
  const expand = (text: string): string =>
    text.replace(/\$\{\{\s*([^}]*?)\s*\}\}/g, (_match, expr: string) => {
      const gh = /^github\.(\w+)$/.exec(expr);
      if (gh) {
        const value = github[gh[1]!];
        if (value === undefined) throw new Error(`unsupported expression: ${expr}`);
        return value;
      }
      const step = /^steps\.([\w-]+)\.outputs\.(\w+)$/.exec(expr);
      if (step) return outputs[step[1]!]?.[step[2]!] ?? '';
      if (/^secrets\.\w+$/.test(expr)) return '';
      throw new Error(`unsupported expression: ${expr}`);
    });

  const steps: StepRun[] = [];
  const finish = (): WorkflowRunResult => ({
    last: steps[steps.length - 1]!,
    steps,
    ok: steps.every((step) => step.status === 0),
  });

  for (const [index, step] of job.steps.entries()) {
    const name = step.name ?? step.uses ?? `step ${index}`;
    let run: StepRun;
    if (step.uses) {
      const action = step.uses.split('@')[0];
      if (action === 'actions/setup-node' || action === 'actions/setup-java') {
        run = { name, status: 0, stdout: '', stderr: '' };
      } else if (action === 'actions/checkout') {
        const withArgs = Object.fromEntries(
          Object.entries(step.with ?? {}).map(([key, value]) => [key, expand(String(value))]),
        );
        const repository = withArgs.repository ?? options.repository;
        const ref = withArgs.ref ?? options.eventSha;
        const dest = resolve(options.workspace, withArgs.path ?? '.');
        const source = options.resolveCheckout(repository, ref);
        const target = /^[0-9a-f]{40}$/.test(ref)
          ? ref
          : ref.replace(/^refs\/heads\//, 'refs/remotes/origin/');
        // As actions/checkout does: fetch just `ref` at `fetch-depth` (default 1; 0 = full
        // history of every branch), never a free local clone that would hide a shallow-history
        // dependency (the DIFF_UNCOMPUTABLE failure on real GitHub).
        const depth = Number(withArgs['fetch-depth'] ?? '1');
        const url = `file://${source}`;
        const fetchArgs =
          depth === 0
            ? ['fetch', '-q', '--no-tags', 'origin', '+refs/heads/*:refs/remotes/origin/*', ref]
            : ['fetch', '-q', '--no-tags', `--depth=${depth}`, 'origin', ref];
        const checkoutTarget =
          depth !== 0
            ? 'FETCH_HEAD'
            : /^[0-9a-f]{40}$/.test(ref)
              ? ref
              : ref.replace(/^refs\/heads\//, 'refs/remotes/origin/');
        let run0: StepRun = { name, status: 0, stdout: '', stderr: '' };
        for (const args of [
          ['init', '-q', dest],
          ['-C', dest, 'remote', 'add', 'origin', url],
          ['-C', dest, ...fetchArgs],
          ['-C', dest, 'checkout', '-q', '--detach', checkoutTarget],
        ]) {
          run0 = { name, ...(await exec('git', args, options.workspace, options.env)) };
          if (run0.status !== 0) break;
        }
        run = run0;
      } else {
        throw new Error(`unsupported action ${step.uses}`);
      }
    } else {
      const outputFile = join(temp, `output-${index}`);
      writeFileSync(outputFile, '');
      const script = join(temp, `step-${index}.sh`);
      writeFileSync(script, expand(step.run ?? ''));
      const stepEnv: NodeJS.ProcessEnv = {
        ...options.env,
        CI: 'true',
        GITHUB_ACTIONS: 'true',
        GITHUB_EVENT_NAME: options.eventName,
        GITHUB_EVENT_PATH: eventPath,
        GITHUB_OUTPUT: outputFile,
        GITHUB_REPOSITORY: options.repository,
        GITHUB_SHA: options.eventSha,
        GITHUB_WORKSPACE: options.workspace,
        RUNNER_TEMP: temp,
      };
      for (const [key, value] of Object.entries(step.env ?? {}))
        stepEnv[key] = expand(String(value));
      const cwd = resolve(options.workspace, step['working-directory'] ?? '.');
      run = {
        name,
        ...(await exec('bash', ['--noprofile', '--norc', '-eo', 'pipefail', script], cwd, stepEnv)),
      };
      if (step.id) {
        const stepOutputs: Record<string, string> = (outputs[step.id] = {});
        for (const line of readFileSync(outputFile, 'utf8').split('\n')) {
          const at = line.indexOf('=');
          if (at > 0) stepOutputs[line.slice(0, at)] = line.slice(at + 1);
        }
      }
    }
    steps.push(run);
    if (run.status !== 0) return finish();
  }
  return finish();
}

/** The `pull_request` payload fields the shipped identity step consumes. */
export function pullRequestPayload(input: {
  repository: string;
  baseRef: string;
  baseSha: string;
  headSha: string;
}): unknown {
  return {
    action: 'synchronize',
    pull_request: {
      base: { ref: input.baseRef, sha: input.baseSha, repo: { full_name: input.repository } },
      head: { sha: input.headSha, repo: { full_name: input.repository } },
    },
  };
}

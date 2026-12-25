import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { WorkstreamStore } from '../storage.js';
import type {
  PullRequestSummary,
  RailProjectConfig,
  RailStatusOption,
  TaskPriority,
  TaskRecord,
  TaskStatus,
} from '../types.js';

const execFileAsync = promisify(execFile);

export const STATUS_TO_RAIL: Record<TaskStatus, RailStatusOption> = {
  todo: 'Todo',
  in_progress: 'In Progress',
  in_review: 'In Review',
  done: 'Done',
  canceled: 'Canceled',
};

export const RAIL_TO_STATUS: Record<string, TaskStatus> = {
  backlog: 'todo',
  todo: 'todo',
  'in progress': 'in_progress',
  'in review': 'in_review',
  done: 'done',
  canceled: 'canceled',
  cancelled: 'canceled',
};

export function formatRailAgentComment(input: {
  provider: string;
  session: string;
  status: 'running' | 'review' | 'idle' | 'done';
  summary?: string;
  url?: string;
}): string {
  const payload: Record<string, string> = {
    provider: input.provider,
    session: input.session,
    status: input.status,
  };
  if (input.url) payload.url = input.url;
  const tag = `<!-- rail:agent ${JSON.stringify(payload)} -->`;
  return input.summary ? `${tag}\n${input.summary}` : tag;
}

export function parseGitHubRemote(remoteUrl: string): { owner: string; repo: string } | null {
  const trimmed = remoteUrl.trim();
  const httpsMatch = /github\.com[/:]([^/]+)\/([^/.]+?)(?:\.git)?$/i.exec(trimmed);
  if (!httpsMatch) return null;
  return { owner: httpsMatch[1], repo: httpsMatch[2] };
}

export class RailGitHubSync {
  constructor(private readonly store: WorkstreamStore) {}

  private async resolveScopedToken(owner?: string): Promise<string | null> {
    const argsList = owner ? [['auth', 'token', '-u', owner], ['auth', 'token']] : [['auth', 'token']];
    for (const args of argsList) {
      try {
        const { stdout } = await execFileAsync('gh', args, { timeout: 10000 });
        const token = stdout.trim();
        if (token) return token;
      } catch {
        // Try next fallback
      }
    }
    return null;
  }

  private async runGh(args: string[], owner?: string): Promise<string> {
    const token = await this.resolveScopedToken(owner);
    const env: NodeJS.ProcessEnv = { ...process.env };
    if (token) env.GH_TOKEN = token;
    const { stdout } = await execFileAsync('gh', args, {
      env,
      cwd: this.store.workspaceRoot,
      timeout: 20000,
      maxBuffer: 10 * 1024 * 1024,
    });
    return stdout.trim();
  }

  async detectRepo(): Promise<{ owner: string; repo: string } | null> {
    try {
      const { stdout } = await execFileAsync(
        'git',
        ['-C', this.store.workspaceRoot, 'remote', 'get-url', 'origin'],
        { timeout: 5000 }
      );
      return parseGitHubRemote(stdout);
    } catch {
      return null;
    }
  }

  async bindProject(input: {
    owner?: string;
    repo?: string;
    projectNumber: number;
    autoSyncOnTaskUpdate?: boolean;
  }): Promise<RailProjectConfig> {
    const detected = await this.detectRepo();
    const owner = input.owner || detected?.owner;
    const repo = input.repo || detected?.repo;
    if (!owner || !repo) {
      throw new Error('Could not infer GitHub owner/repo from git remote origin. Pass owner and repo explicitly.');
    }

    const fieldSelection = `
      id
      title
      fields(first: 50) {
        nodes {
          ... on ProjectV2SingleSelectField {
            id
            name
            options { id name }
          }
        }
      }
    `;

    let project: GraphProject | null | undefined;
    for (const rootType of ['user', 'organization'] as const) {
      const query = `
        query($owner: String!, $number: Int!) {
          ${rootType}(login: $owner) {
            projectV2(number: $number) {
              ${fieldSelection}
            }
          }
        }
      `;
      try {
        const raw = await this.runGh(
          [
            'api',
            'graphql',
            '-f',
            `query=${query}`,
            '-f',
            `owner=${owner}`,
            '-F',
            `number=${input.projectNumber}`,
          ],
          owner
        );
        const parsed = JSON.parse(raw) as {
          data?: {
            user?: { projectV2?: GraphProject | null };
            organization?: { projectV2?: GraphProject | null };
          };
        };
        project = parsed.data?.[rootType]?.projectV2;
        if (project) break;
      } catch {
        // Try next owner type (user -> organization)
      }
    }
    if (!project) {
      throw new Error(`Project v2 #${input.projectNumber} not found under ${owner}`);
    }

    const statusOptions: Partial<Record<RailStatusOption, string>> = {};
    const priorityOptions: Partial<Record<TaskPriority, string>> = {};
    let statusFieldId: string | undefined;
    let priorityFieldId: string | undefined;

    for (const node of project.fields?.nodes || []) {
      if (!node || !node.name) continue;
      if (node.name.toLowerCase() === 'status') {
        statusFieldId = node.id;
        for (const opt of node.options || []) {
          statusOptions[opt.name as RailStatusOption] = opt.id;
        }
      } else if (node.name.toLowerCase() === 'priority') {
        priorityFieldId = node.id;
        for (const opt of node.options || []) {
          priorityOptions[opt.name as TaskPriority] = opt.id;
        }
      }
    }

    const railConfig: RailProjectConfig = {
      enabled: true,
      owner,
      repo,
      projectNumber: input.projectNumber,
      projectId: project.id,
      projectTitle: project.title,
      statusFieldId,
      statusOptions,
      priorityFieldId,
      priorityOptions,
      autoSyncOnTaskUpdate: input.autoSyncOnTaskUpdate ?? true,
      lastSyncedAt: new Date().toISOString(),
      lastError: null,
    };

    this.store.saveState({ rail: railConfig });
    return railConfig;
  }

  async syncTask(task: TaskRecord): Promise<TaskRecord> {
    const rail = this.store.getState().rail;
    if (!rail.enabled || !rail.owner || !rail.repo || !rail.projectNumber || !rail.projectId) {
      return task;
    }

    let ref = task.githubIssue ? { ...task.githubIssue } : null;

    try {
      if (!ref) {
        const body = [
          task.notes || 'Managed by agy-workstream.',
          '',
          `<!-- agy-workstream:task ${task.id} -->`,
          `<!-- rail:agent {"provider":"antigravity","session":"${task.id}","status":"idle"} -->`,
        ].join('\n');
        const createdUrl = await this.runGh(
          ['issue', 'create', '-R', `${rail.owner}/${rail.repo}`, '--title', `[${task.id}] ${task.title}`, '--body', body],
          rail.owner
        );
        const numMatch = /\/issues\/(\d+)/.exec(createdUrl);
        if (!numMatch) throw new Error(`Unexpected gh issue create output: ${createdUrl}`);
        const number = Number(numMatch[1]);
        const nodeId = await this.runGh(
          ['issue', 'view', String(number), '-R', `${rail.owner}/${rail.repo}`, '--json', 'id', '--jq', '.id'],
          rail.owner
        );
        const itemJson = await this.runGh(
          ['project', 'item-add', String(rail.projectNumber), '--owner', rail.owner, '--url', createdUrl, '--format', 'json'],
          rail.owner
        );
        const itemParsed = JSON.parse(itemJson) as { id?: string };
        ref = {
          owner: rail.owner,
          repo: rail.repo,
          number,
          url: createdUrl,
          nodeId,
          projectItemId: itemParsed.id,
          lastSyncedAt: new Date().toISOString(),
        };
      }

      // Sync Project v2 Status
      const railStatus = STATUS_TO_RAIL[task.status];
      const optionId = rail.statusOptions?.[railStatus];
      if (ref.projectItemId && rail.statusFieldId && optionId) {
        await this.runGh(
          [
            'project',
            'item-edit',
            '--project-id',
            rail.projectId,
            '--id',
            ref.projectItemId,
            '--field-id',
            rail.statusFieldId,
            '--single-select-option-id',
            optionId,
          ],
          rail.owner
        );
      }

      // Sync Fishbone parent -> sub-issue if parent already linked
      if (task.parentTaskId && ref.nodeId) {
        const parent = this.store.readTask(task.parentTaskId);
        if (parent?.githubIssue?.nodeId) {
          await this.runGh(
            [
              'api',
              'graphql',
              '-H',
              'GraphQL-Features: sub_issues',
              '-f',
              'query=mutation($parentId: ID!, $subId: ID!) { addSubIssue(input: { issueId: $parentId, subIssueId: $subId }) { issue { number } subIssue { number } } }',
              '-f',
              `parentId=${parent.githubIssue.nodeId}`,
              '-f',
              `subId=${ref.nodeId}`,
            ],
            rail.owner
          ).catch(() => {
            // Already linked or unsupported on repo
          });
        }
      }

      ref.lastSyncedAt = new Date().toISOString();
      const updated = this.store.updateTask(task.id, {
        githubIssue: ref,
        addLinks: [{ url: { url: ref.url, label: `#${ref.number}` } }],
      });
      this.store.saveState({ rail: { ...rail, lastSyncedAt: ref.lastSyncedAt, lastError: null } });
      return updated;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.store.saveState({ rail: { ...rail, lastError: msg } });
      throw err;
    }
  }

  async postAgentBadge(
    taskId: string,
    input: { provider: string; session: string; status: 'running' | 'review' | 'idle' | 'done'; summary?: string }
  ): Promise<void> {
    const rail = this.store.getState().rail;
    const task = this.store.readTask(taskId);
    if (!rail.enabled || !task?.githubIssue) return;
    const comment = formatRailAgentComment(input);
    await this.runGh(
      [
        'issue',
        'comment',
        String(task.githubIssue.number),
        '-R',
        `${task.githubIssue.owner}/${task.githubIssue.repo}`,
        '--body',
        comment,
      ],
      task.githubIssue.owner
    ).catch(() => {
      // Non-fatal badge sync failure
    });
  }

  async syncAllTasks(): Promise<{ synced: number; errors: Array<{ taskId: string; error: string }> }> {
    const { tasks } = this.store.listTasks();
    let synced = 0;
    const errors: Array<{ taskId: string; error: string }> = [];
    for (const task of tasks) {
      try {
        await this.syncTask(task);
        synced += 1;
      } catch (err) {
        errors.push({ taskId: task.id, error: err instanceof Error ? err.message : String(err) });
      }
    }
    return { synced, errors };
  }

  private prCache: { repo: string; at: number; prs: PullRequestSummary[] } | null = null;

  async listPullRequests(forceRefresh = false): Promise<{
    repo: string | null;
    prs: PullRequestSummary[];
  }> {
    const rail = this.store.getState().rail;
    let owner = rail.owner;
    let repo = rail.repo;
    if (!owner || !repo) {
      const detected = await this.detectRepo();
      owner = detected?.owner;
      repo = detected?.repo;
    }
    if (!owner || !repo) return { repo: null, prs: [] };
    const fullRepo = `${owner}/${repo}`;
    if (!forceRefresh && this.prCache && this.prCache.repo === fullRepo && Date.now() - this.prCache.at < 15000) {
      return { repo: fullRepo, prs: this.prCache.prs };
    }
    try {
      const raw = await this.runGh(
        [
          'pr',
          'list',
          '-R',
          fullRepo,
          '--state',
          'all',
          '--limit',
          '40',
          '--json',
          'number,title,state,url,headRefName,additions,deletions,updatedAt,isDraft,statusCheckRollup',
        ],
        owner
      );
      const parsed = JSON.parse(raw) as Array<{
        number: number;
        title: string;
        state: 'OPEN' | 'MERGED' | 'CLOSED';
        url: string;
        headRefName: string;
        additions?: number;
        deletions?: number;
        updatedAt: string;
        isDraft?: boolean;
        statusCheckRollup?: Array<{ state?: string; conclusion?: string; status?: string }> | null;
      }>;
      const prs: PullRequestSummary[] = parsed.map((p) => {
        const checks = Array.isArray(p.statusCheckRollup) ? p.statusCheckRollup : [];
        let ciStatus: PullRequestSummary['ciStatus'] = 'none';
        if (checks.length > 0) {
          const hasFail = checks.some((c) => {
            const v = (c.conclusion || c.state || '').toUpperCase();
            return v === 'FAILURE' || v === 'ERROR' || v === 'CANCELLED' || v === 'TIMED_OUT';
          });
          const hasPending = checks.some((c) => {
            const s = (c.status || c.state || '').toUpperCase();
            return s === 'PENDING' || s === 'IN_PROGRESS' || s === 'QUEUED';
          });
          ciStatus = hasFail ? 'fail' : hasPending ? 'pending' : 'pass';
        }
        return {
          number: p.number,
          title: p.title,
          state: p.state,
          isDraft: Boolean(p.isDraft),
          url: p.url,
          headRefName: p.headRefName || '',
          repo: repo!,
          additions: typeof p.additions === 'number' ? p.additions : 0,
          deletions: typeof p.deletions === 'number' ? p.deletions : 0,
          updatedAt: p.updatedAt,
          ciStatus,
        };
      });
      this.prCache = { repo: fullRepo, at: Date.now(), prs };
      return { repo: fullRepo, prs };
    } catch {
      return { repo: fullRepo, prs: this.prCache?.prs || [] };
    }
  }
}

interface GraphProject {
  id: string;
  title: string;
  fields?: {
    nodes?: Array<{
      id?: string;
      name?: string;
      options?: Array<{ id: string; name: string }>;
    }>;
  };
}

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { WorkstreamStore } from '../storage.js';
import type {
  GitHubIssueRef,
  PullRequestSummary,
  RailProjectConfig,
  RailStatusOption,
  TaskLink,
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

/** A GitHub Projects v2 item fetched from the remote board. */
export interface RemoteProjectItem {
  /** ProjectV2Item node ID (PVTI_...). */
  itemId: string;
  /** Issue node ID (I_...) when the item is backed by an Issue. */
  issueNodeId?: string;
  /** Issue number on GitHub. */
  number?: number;
  title: string;
  body?: string;
  url?: string;
  state?: string; // 'OPEN' | 'CLOSED' | 'MERGED'?
  /** owner/repo of the backing issue repository. */
  repo?: string;
  /** Raw Status field option name, e.g. 'In Progress'. */
  statusName?: string;
  /** Raw Priority field option name, e.g. 'High'. */
  priorityName?: string;
}

export interface RemoteProjectItemPatch {
  title?: string;
  notes?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  githubIssue?: GitHubIssueRef;
}

export interface ReconcileResult {
  updates: Array<{ taskId: string; patch: RemoteProjectItemPatch }>;
  creates: Array<{
    title: string;
    notes: string;
    status: TaskStatus;
    priority?: TaskPriority;
    githubIssue: GitHubIssueRef;
  }>;
}

const TASK_PREFIX_RE = /^\[(TASK-\d+)\]\s*/;

export function stripTaskPrefix(title: string): string {
  return title.replace(TASK_PREFIX_RE, '').trim();
}

function taskIdFromTitle(title: string): string | null {
  const m = TASK_PREFIX_RE.exec(title);
  return m ? m[1] : null;
}

function sameRepo(a: { owner: string; repo: string }, b: { owner: string; repo: string }): boolean {
  return a.owner.toLowerCase() === b.owner.toLowerCase() && a.repo.toLowerCase() === b.repo.toLowerCase();
}

export type MergeMethod = 'squash' | 'merge' | 'rebase';

export const MERGE_METHOD_LABELS: Record<MergeMethod, string> = {
  squash: 'Squash and merge',
  merge: 'Create a merge commit',
  rebase: 'Rebase and merge',
};

/** Normalize a GitHub PR/Issue URL to its canonical `https://github.com/{owner}/{repo}/{pull|issues}/{number}` form. */
export function normalizeGitHubIssueOrPrUrl(url: string): string | null {
  const m = /github\.com\/([^/\s]+)\/([^/\s]+)\/(pull|issues)\/(\d+)/i.exec(url.trim());
  if (!m) return null;
  const owner = m[1];
  const repo = m[2].replace(/\.git$/i, '');
  const kind = m[3].toLowerCase() === 'pull' ? 'pull' : 'issues';
  const num = m[4].replace(/^0+(?=\d)/, '');
  return `https://github.com/${owner}/${repo}/${kind}/${num}`;
}

/** Extract the repo-local `#N` issue/PR number from a GitHub issue or pull URL. */
export function githubIssueNumberFromUrl(url: string): number | null {
  const m = /github\.com\/[^/\s]+\/[^/\s]+\/(?:issues|pull)\/(\d+)/i.exec(url.trim());
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Find the local task linked to a merged pull request. Matching precedence:
 *  1. `pr_url` / `url` task link whose normalized URL equals the PR URL.
 *  2. `githubIssue` ref whose `owner/repo#number` matches the PR.
 *  3. `url` / `pr_url` link containing `#N` or `/pull/N` for the same repo.
 *  4. Task `notes` / `links` text mentioning `#N` or `Closes #N` / `Refs #N` / `Fixes #N`.
 */
export function findTaskForPullRequest(
  tasks: TaskRecord[],
  pr: { url: string; number: number; repo?: string }
): TaskRecord | null {
  const canonical = normalizeGitHubIssueOrPrUrl(pr.url);
  const prNumber = pr.number;
  const repoRef = pr.repo ? pr.repo.toLowerCase() : null;

  const linkUrl = (l: TaskLink): string | null => {
    if ('pr_url' in l) return l.pr_url;
    if ('url' in l) return l.url.url;
    return null;
  };

  // Pass 1: exact normalized URL match on pr_url / url links.
  for (const t of tasks) {
    for (const l of t.links || []) {
      const u = linkUrl(l);
      if (u && canonical && normalizeGitHubIssueOrPrUrl(u) === canonical) return t;
    }
  }

  // Pass 2: githubIssue ref matches owner/repo + number.
  if (repoRef) {
    const [owner, repo] = repoRef.split('/');
    for (const t of tasks) {
      const gi = t.githubIssue;
      if (!gi) continue;
      if (
        gi.number === prNumber &&
        gi.owner.toLowerCase() === owner?.toLowerCase() &&
        gi.repo.toLowerCase() === repo?.toLowerCase()
      ) {
        return t;
      }
    }
  }

  // Pass 3: any link URL whose extracted number equals prNumber and (when repo known) same repo.
  for (const t of tasks) {
    for (const l of t.links || []) {
      const u = linkUrl(l);
      if (!u) continue;
      const num = githubIssueNumberFromUrl(u);
      if (num !== prNumber) continue;
      if (repoRef) {
        const m = /github\.com\/([^/\s]+)\/([^/\s]+)/i.exec(u);
        if (m) {
          const linkRepo = `${m[1]}/${m[2].replace(/\.git$/i, '')}`.toLowerCase();
          if (linkRepo !== repoRef) continue;
        }
      }
      return t;
    }
  }

  // Pass 4: notes / link labels mentioning closing keywords + #N.
  const mentionRe = new RegExp(`(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|ref(?:s|erence[sd])?)\\s+#${prNumber}\\b`, 'i');
  for (const t of tasks) {
    if (mentionRe.test(t.notes || '')) return t;
    for (const l of t.links || []) {
      const label = 'document' in l ? l.document.label : 'url' in l ? l.url.label : undefined;
      if (label && mentionRe.test(label)) return t;
    }
  }

  return null;
}

/**
 * Pure reconciliation between local task records and remote GitHub Projects v2 items.
 *
 * Matching precedence for a remote item:
 *  1. `githubIssue.number` on a local task when the item repo matches (same repo).
 *  2. `[TASK-N]` prefix in the remote title (stripped before storing/patching).
 *
 * Remote `Status` is mapped via `RAIL_TO_STATUS`; remote `Priority` is applied when it
 * is one of `Urgent|High|Medium|Low`. Local links (plan.md, session_id, pr_url, docs,
 * etc.) are never touched by this helper — `patch` only carries scalar fields and a
 * `githubIssue` ref for newly-linked or refreshed links.
 */
export function reconcileRemoteProjectItems(
  localTasks: TaskRecord[],
  remoteItems: RemoteProjectItem[],
  context?: { owner?: string; repo?: string }
): ReconcileResult {
  const result: ReconcileResult = { updates: [], creates: [] };
  if (remoteItems.length === 0) return result;

  const byIssueNumber = new Map<string, TaskRecord>();
  const byTaskId = new Map<string, TaskRecord>();
  for (const t of localTasks) {
    byTaskId.set(t.id.toUpperCase(), t);
    if (t.githubIssue && t.githubIssue.number) {
      const key = `${t.githubIssue.owner.toLowerCase()}/${t.githubIssue.repo.toLowerCase()}#${t.githubIssue.number}`;
      byIssueNumber.set(key, t);
    }
  }

  const claimed = new Set<string>();

  for (const item of remoteItems) {
    if (!item.number) continue; // PRs/drafts have no issue number; skip

    let matched: TaskRecord | undefined;
    if (item.repo && context?.owner && context?.repo) {
      matched = byIssueNumber.get(`${context.owner.toLowerCase()}/${context.repo.toLowerCase()}#${item.number}`);
    }
    if (!matched && item.repo) {
      const [owner, repo] = item.repo.split('/');
      if (owner && repo) {
        matched = byIssueNumber.get(`${owner.toLowerCase()}/${repo.toLowerCase()}#${item.number}`);
      }
    }
    if (!matched) {
      const tid = taskIdFromTitle(item.title);
      if (tid) matched = byTaskId.get(tid.toUpperCase());
    }
    if (!matched || claimed.has(matched.id)) continue;
    claimed.add(matched.id);

    const patch: RemoteProjectItemPatch = {};
    const cleanTitle = stripTaskPrefix(item.title);
    if (cleanTitle && cleanTitle !== matched.title) patch.title = cleanTitle;

    const mappedStatus = item.statusName ? RAIL_TO_STATUS[item.statusName.toLowerCase()] : undefined;
    if (mappedStatus && mappedStatus !== matched.status) patch.status = mappedStatus;

    const prio = item.priorityName as TaskPriority | undefined;
    if (prio && ['Urgent', 'High', 'Medium', 'Low'].includes(prio) && prio !== matched.priority) {
      patch.priority = prio;
    }

    if (!matched.githubIssue && item.number && item.url) {
      const [owner, repo] = (item.repo || `${context?.owner}/${context?.repo}`).split('/');
      if (owner && repo) {
        patch.githubIssue = {
          owner,
          repo,
          number: item.number,
          url: item.url,
          nodeId: item.issueNodeId,
          projectItemId: item.itemId,
          lastSyncedAt: new Date().toISOString(),
        };
      }
    } else if (matched.githubIssue) {
      // Refresh node/item ids if they changed remotely, keep local links intact.
      const gi = matched.githubIssue;
      const nextGi: GitHubIssueRef = { ...gi };
      let changed = false;
      if (item.issueNodeId && item.issueNodeId !== gi.nodeId) {
        nextGi.nodeId = item.issueNodeId;
        changed = true;
      }
      if (item.itemId && item.itemId !== gi.projectItemId) {
        nextGi.projectItemId = item.itemId;
        changed = true;
      }
      if (item.url && item.url !== gi.url) {
        nextGi.url = item.url;
        changed = true;
      }
      if (changed) {
        nextGi.lastSyncedAt = new Date().toISOString();
        patch.githubIssue = nextGi;
      }
    }

    if (Object.keys(patch).length > 0) {
      result.updates.push({ taskId: matched.id, patch });
    }
  }

  // Create new tasks for remote items not claimed by any local task.
  for (const item of remoteItems) {
    if (!item.number) continue;
    // Determine if this item was already matched (or skipped because dup).
    let matched: TaskRecord | undefined;
    if (item.repo && context?.owner && context?.repo) {
      matched = byIssueNumber.get(`${context.owner.toLowerCase()}/${context.repo.toLowerCase()}#${item.number}`);
    }
    if (!matched && item.repo) {
      const [owner, repo] = item.repo.split('/');
      if (owner && repo) {
        matched = byIssueNumber.get(`${owner.toLowerCase()}/${repo.toLowerCase()}#${item.number}`);
      }
    }
    if (!matched) {
      const tid = taskIdFromTitle(item.title);
      if (tid) matched = byTaskId.get(tid.toUpperCase());
    }
    if (matched) continue; // already handled above

    const tidFromTitle = taskIdFromTitle(item.title);
    if (tidFromTitle && byTaskId.has(tidFromTitle.toUpperCase())) continue; // local task exists but wasn't matched by issue

    const [owner, repo] = (item.repo || `${context?.owner || ''}/${context?.repo || ''}`).split('/');
    if (!owner || !repo || !item.url) continue;

    const status = item.statusName ? (RAIL_TO_STATUS[item.statusName.toLowerCase()] ?? 'todo') : 'todo';
    const priority = item.priorityName && ['Urgent', 'High', 'Medium', 'Low'].includes(item.priorityName)
      ? (item.priorityName as TaskPriority)
      : undefined;

    result.creates.push({
      title: stripTaskPrefix(item.title),
      notes: item.body || '',
      status,
      priority,
      githubIssue: {
        owner,
        repo,
        number: item.number,
        url: item.url,
        nodeId: item.issueNodeId,
        projectItemId: item.itemId,
        lastSyncedAt: new Date().toISOString(),
      },
    });
  }

  return result;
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

  /**
   * List GitHub Projects v2 boards visible to `owner` (defaults to the detected
   * repo owner). Uses scoped `GH_TOKEN` per call; never invokes `gh auth switch`.
   */
  async listRepoProjects(owner?: string): Promise<{
    owner: string | null;
    repo: string | null;
    projects: Array<{ number: number; title: string; url: string; closed: boolean }>;
  }> {
    let resolvedOwner: string | null = owner ?? null;
    let resolvedRepo: string | null = null;
    if (!resolvedOwner) {
      const detected = await this.detectRepo();
      resolvedOwner = detected?.owner ?? null;
      resolvedRepo = detected?.repo ?? null;
    }
    if (!resolvedOwner) return { owner: null, repo: resolvedRepo, projects: [] };

    try {
      const raw = await this.runGh(
        ['project', 'list', '--owner', resolvedOwner, '--format', 'json', '--limit', '50'],
        resolvedOwner
      );
      const parsed = JSON.parse(raw) as Array<{
        number?: number;
        title?: string;
        url?: string;
        closed?: boolean;
      }>;
      const projects = (Array.isArray(parsed) ? parsed : [])
        .filter((p) => typeof p.number === 'number' && p.title)
        .map((p) => ({
          number: p.number as number,
          title: p.title as string,
          url: p.url || `https://github.com/${resolvedOwner}?project=${p.number}`,
          closed: Boolean(p.closed),
        }));
      return { owner: resolvedOwner, repo: resolvedRepo, projects };
    } catch {
      return { owner: resolvedOwner, repo: resolvedRepo, projects: [] };
    }
  }

  /**
   * Fetch all items on the bound GitHub Projects v2 board. Tries `user` first,
   * then `organization` as separate GraphQL queries (user logins return NOT_FOUND
   * for `organization`, and combining both in one query fails).
   */
  async pullFromProject(): Promise<RemoteProjectItem[]> {
    const rail = this.store.getState().rail;
    if (!rail.enabled || !rail.owner || !rail.repo || !rail.projectNumber || !rail.projectId) {
      return [];
    }
    const owner = rail.owner;
    const repo = rail.repo;

    const fetchPageFields = async (
      rootType: 'user' | 'organization',
      cursor?: string
    ): Promise<{ items: RemoteProjectItem[]; endCursor?: string; hasNextPage: boolean } | null> => {
      const query = `
        query($owner: String!, $number: Int!, $cursor: String) {
          ${rootType}(login: $owner) {
            projectV2(number: $number) {
              items(first: 100, after: $cursor) {
                pageInfo { hasNextPage endCursor }
                nodes {
                  id
                  fieldValues(first: 20) {
                    nodes {
                      ... on ProjectV2ItemFieldSingleSelectValue {
                        name
                        field { ... on ProjectV2SingleSelectField { name } }
                      }
                    }
                  }
                  content {
                    ... on Issue {
                      id number title body url state
                      repository { nameWithOwner }
                    }
                    ... on PullRequest {
                      id number title body url state
                      repository { nameWithOwner }
                    }
                    ... on DraftIssue { id title body }
                  }
                }
              }
            }
          }
        }
      `;
      const args = [
        'api',
        'graphql',
        '-f',
        `query=${query}`,
        '-f',
        `owner=${owner}`,
        '-F',
        `number=${rail.projectNumber}`,
      ];
      if (cursor) args.push('-f', `cursor=${cursor}`);
      let raw: string;
      try {
        raw = await this.runGh(args, owner);
      } catch {
        return null;
      }
      const parsed = JSON.parse(raw) as {
        data?: {
          user?: { projectV2?: { items?: { pageInfo?: { hasNextPage?: boolean; endCursor?: string }; nodes?: unknown[] } } | null };
          organization?: { projectV2?: { items?: { pageInfo?: { hasNextPage?: boolean; endCursor?: string }; nodes?: unknown[] } } | null };
        };
        errors?: Array<{ message?: string }>;
      };
      const project = parsed.data?.[rootType]?.projectV2;
      if (!project?.items) return null;
      const nodes = (project.items.nodes || []) as Array<Record<string, unknown>>;
      const items: RemoteProjectItem[] = [];
      for (const node of nodes) {
        const content = node?.content as Record<string, unknown> | null | undefined;
        if (!content || typeof content !== 'object') continue;
        const typename = (content.__typename as string) || '';
        const isIssue = typename === 'Issue';
        const isPr = typename === 'PullRequest';
        const isDraft = typename === 'DraftIssue';
        if (!isIssue && !isPr && !isDraft) continue;

        let statusName: string | undefined;
        let priorityName: string | undefined;
        const fv = node.fieldValues as { nodes?: Array<Record<string, unknown>> } | undefined;
        for (const fvn of fv?.nodes || []) {
          const fieldObj = fvn.field as { name?: string } | undefined;
          const fname = fieldObj?.name?.toLowerCase();
          const valName = fvn.name as string | undefined;
          if (!valName) continue;
          if (fname === 'status') statusName = valName;
          else if (fname === 'priority') priorityName = valName;
        }

        items.push({
          itemId: String(node.id || ''),
          issueNodeId: isIssue || isPr ? String(content.id || '') : undefined,
          number: typeof content.number === 'number' ? content.number : undefined,
          title: String(content.title || ''),
          body: typeof content.body === 'string' ? content.body : undefined,
          url: typeof content.url === 'string' ? content.url : undefined,
          state: typeof content.state === 'string' ? content.state : undefined,
          repo: (content.repository as { nameWithOwner?: string } | undefined)?.nameWithOwner,
          statusName,
          priorityName,
        });
      }
      return {
        items,
        endCursor: project.items.pageInfo?.endCursor,
        hasNextPage: Boolean(project.items.pageInfo?.hasNextPage),
      };
    };

    // Try user first, then organization. Each is a separate GraphQL query because
    // a login that is not an organization returns NOT_FOUND for `organization`.
    for (const rootType of ['user', 'organization'] as const) {
      const allItems: RemoteProjectItem[] = [];
      let cursor: string | undefined;
      let ok = true;
      let guard = 0;
      while (guard < 20) {
        guard += 1;
        const page = await fetchPageFields(rootType, cursor);
        if (!page) {
          ok = false;
          break;
        }
        allItems.push(...page.items);
        if (!page.hasNextPage || !page.endCursor) break;
        cursor = page.endCursor;
      }
      if (ok) return allItems;
    }
    return [];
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

  /**
   * Bidirectional sync: pull remote Project v2 items first (creating/updating
   * local tasks via `reconcileRemoteProjectItems`), then push local tasks that
   * are not yet linked to a GitHub Issue.
   *
   * Returns `{ synced, pulledCreated, pulledUpdated, pushed, errors }` where
   * `synced` is the total number of tasks touched for backward compatibility.
   */
  async syncAllTasks(): Promise<{
    synced: number;
    pulledCreated: number;
    pulledUpdated: number;
    pushed: number;
    errors: Array<{ taskId: string; error: string }>;
  }> {
    const rail = this.store.getState().rail;
    const errors: Array<{ taskId: string; error: string }> = [];
    let pulledCreated = 0;
    let pulledUpdated = 0;
    let pushed = 0;

    // --- Pull: remote -> local ---
    if (rail.enabled && rail.owner && rail.repo && rail.projectNumber && rail.projectId) {
      try {
        const remoteItems = await this.pullFromProject();
        const { tasks } = this.store.listTasks();
        const { updates, creates } = reconcileRemoteProjectItems(tasks, remoteItems, {
          owner: rail.owner,
          repo: rail.repo,
        });

        for (const u of updates) {
          try {
            const patch = u.patch;
            const input: Parameters<WorkstreamStore['updateTask']>[1] = {};
            if (patch.title !== undefined) input.title = patch.title;
            if (patch.status !== undefined) input.status = patch.status;
            if (patch.priority !== undefined) input.priority = patch.priority;
            if (patch.githubIssue !== undefined) input.githubIssue = patch.githubIssue;
            this.store.updateTask(u.taskId, input);
            pulledUpdated += 1;
          } catch (err) {
            errors.push({ taskId: u.taskId, error: err instanceof Error ? err.message : String(err) });
          }
        }

        for (const c of creates) {
          try {
            const created = this.store.createTask({
              title: c.title,
              notes: c.notes,
              status: c.status,
              priority: c.priority,
              links: c.githubIssue?.url
                ? [{ url: { url: c.githubIssue.url, label: `#${c.githubIssue.number}` } }]
                : [],
            });
            this.store.updateTask(created.id, { githubIssue: c.githubIssue });
            pulledCreated += 1;
          } catch (err) {
            errors.push({ taskId: 'remote', error: err instanceof Error ? err.message : String(err) });
          }
        }
      } catch (err) {
        errors.push({ taskId: 'pull', error: err instanceof Error ? err.message : String(err) });
      }
    }

    // --- Push: local -> remote (only tasks without a githubIssue) ---
    const { tasks } = this.store.listTasks();
    let synced = 0;
    for (const task of tasks) {
      if (task.githubIssue) {
        // Already linked; still refresh status/fields on the remote board.
        try {
          await this.syncTask(task);
          synced += 1;
        } catch (err) {
          errors.push({ taskId: task.id, error: err instanceof Error ? err.message : String(err) });
        }
        continue;
      }
      try {
        await this.syncTask(task);
        synced += 1;
        pushed += 1;
      } catch (err) {
        errors.push({ taskId: task.id, error: err instanceof Error ? err.message : String(err) });
      }
    }

    const totalTouched = synced + pulledCreated + pulledUpdated;
    return { synced: totalTouched, pulledCreated, pulledUpdated, pushed, errors };
  }

  /**
   * Merge an open pull request via `gh pr merge` with a scoped `GH_TOKEN`
   * (never `gh auth switch`). On success, clears the PR cache, marks the
   * linked local task `done`, syncs its GitHub Project v2 status to `Done`,
   * and closes the backing GitHub Issue with `--reason completed`.
   */
  async mergePullRequest(input: {
    prNumber: number;
    method?: MergeMethod;
    deleteBranch?: boolean;
  }): Promise<{
    merged: boolean;
    prNumber: number;
    method: MergeMethod;
    taskId: string | null;
    issueClosed: boolean;
  }> {
    const method: MergeMethod = input.method ?? 'squash';
    const deleteBranch = input.deleteBranch ?? true;
    const rail = this.store.getState().rail;
    let owner = rail.owner;
    let repo = rail.repo;
    if (!owner || !repo) {
      const detected = await this.detectRepo();
      owner = detected?.owner;
      repo = detected?.repo;
    }
    if (!owner || !repo) {
      throw new Error('Could not infer GitHub owner/repo from git remote origin or Rail binding.');
    }
    const fullRepo = `${owner}/${repo}`;

    const args = [
      'pr',
      'merge',
      String(input.prNumber),
      '-R',
      fullRepo,
      '--' + method,
    ];
    if (deleteBranch) args.push('--delete-branch');
    await this.runGh(args, owner);

    this.prCache = null;

    // Locate the PR URL for task matching and issue closing.
    let prUrl = `https://github.com/${fullRepo}/pull/${input.prNumber}`;
    try {
      const viewRaw = await this.runGh(
        ['pr', 'view', String(input.prNumber), '-R', fullRepo, '--json', 'url,state'],
        owner
      );
      const view = JSON.parse(viewRaw) as { url?: string; state?: string };
      if (view.url) prUrl = view.url;
      if (view.state && view.state.toUpperCase() !== 'MERGED') {
        // `gh pr merge` returned success but state disagrees; still proceed with local sync.
      }
    } catch {
      // Non-fatal; fall back to constructed URL.
    }

    const { tasks } = this.store.listTasks();
    const linked = findTaskForPullRequest(tasks, {
      url: prUrl,
      number: input.prNumber,
      repo: fullRepo,
    });

    let taskId: string | null = null;
    let issueClosed = false;

    if (linked) {
      taskId = linked.id;
      try {
        const updated = this.store.updateTask(linked.id, { status: 'done' });
        // Sync the GitHub Project v2 status to Done (and close the issue below).
        await this.syncTask(updated).catch(() => undefined);
      } catch {
        // Task update failure is non-fatal; merge already succeeded.
      }

      const gi = linked.githubIssue;
      if (gi && gi.number) {
        try {
          const stateRaw = await this.runGh(
            ['issue', 'view', String(gi.number), '-R', `${gi.owner}/${gi.repo}`, '--json', 'state', '--jq', '.state'],
            gi.owner
          );
          if (stateRaw.trim().toUpperCase() === 'OPEN') {
            await this.runGh(
              ['issue', 'close', String(gi.number), '-R', `${gi.owner}/${gi.repo}`, '--reason', 'completed'],
              gi.owner
            );
            issueClosed = true;
          }
        } catch {
          // Issue close is best-effort.
        }
      }
    }

    return { merged: true, prNumber: input.prNumber, method, taskId, issueClosed };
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

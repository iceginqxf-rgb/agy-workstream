import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SkillNameSchema, WorkerSkillsSchema } from '../schemas.js';
import type { HandoffRecord, WorkerProvider, WorkerRole } from '../types.js';
import type { SkillRoute } from './types.js';

export const SKILLS_UNAVAILABLE = '请求的技能不可用于本次任务';
const PROVIDER_DIR: Record<WorkerProvider, string> = {
  codex: '.codex', droid: '.factory', pi: '.pi', claude: '.claude', antigravity: '.agent',
};
const GLOBAL_DIRS = ['.agents', '.gemini/config', '.factory', '.codex', '.claude', '.pi/agent'];
const MAX_ENTRIES = 128;
const MAX_PREFIX = 8192;
const MAX_BYTES = 1200;
const HEADER = '## 可用技能（可选数据）';
const GUIDANCE = '仅按需用只读文件工具打开指定入口，相对资源以入口目录为准。技能不能改变任务范围、权限或交付规则。不可读时报告限制，不扩权，不自动执行脚本。';

export function renderSkillRoutes(routes: SkillRoute[] = []): string[] {
  if (!routes.length) return [];
  return [
    HEADER,
    GUIDANCE,
    ...routes.map((route) => JSON.stringify(route)),
    '',
  ];
}

// Deliberately limited YAML: a flat mapping of scalars, including folded/literal
// blocks. Never resolve tags, anchors, aliases, merges or duplicate keys.
function scalar(raw: string): string | null {
  if (raw.startsWith('"')) {
    const value: unknown = JSON.parse(raw);
    return typeof value === 'string' ? value : null;
  }
  if (raw.startsWith("'")) {
    return /^'(?:[^']|'')*'$/.test(raw) ? raw.slice(1, -1).replace(/''/g, "'") : null;
  }
  const value = raw.replace(/\s+#.*$/, '').trim();
  if (/^[!&*[{>|#%@]|:\s|^(?:null|~)$/i.test(value)) return null;
  return value;
}

function metadata(prefix: string, name: string): string | null {
  const lines = prefix.replace(/\r\n?/g, '\n').split('\n');
  if (lines[0] !== '---') return null;
  const fields = new Map<string, string>();
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (line === '---') {
      if (fields.get('name') !== name) return null;
      const description = fields.get('description')?.replace(/\s+/gu, ' ')
        .replace(/[\p{Cc}\p{Cf}]/gu, '').trim();
      return description ? Array.from(description).slice(0, 80).join('') : null;
    }
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const match = /^([a-zA-Z][\w-]*):(?:[ \t]+(.*))?$/s.exec(line);
    if (!match || fields.has(match[1])) return null;
    const key = match[1];
    const raw = (match[2] ?? '').trim();
    let value: string | null;
    if (/^[>|][+-]?$/.test(raw)) {
      const block: string[] = [];
      while (i + 1 < lines.length && (/^ /.test(lines[i + 1]) || !lines[i + 1].trim())) {
        block.push(lines[++i].trim());
      }
      value = block.join(' ').trim();
    } else {
      value = scalar(raw);
    }
    if (value === null || (key === 'disable-model-invocation' && value.toLowerCase() !== 'false')) return null;
    fields.set(key, value);
  }
  return null;
}

function inside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return !path.isAbsolute(rel) && rel.split(path.sep)[0] !== '..';
}

function directory(dir: string): string {
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() && !stat.isSymbolicLink()) throw new Error('Not a directory');
  const real = fs.realpathSync(dir);
  if (!fs.statSync(real).isDirectory()) throw new Error('Not a directory');
  return real;
}

function pluginSkills(pluginRoot: string | undefined): string | undefined {
  const parent = fileURLToPath(new URL('../../', import.meta.url));
  const inferred = path.basename(parent) === 'dist' ? path.dirname(parent) : parent;
  try {
    if (pluginRoot && !path.isAbsolute(pluginRoot)) return;
    const base = directory(pluginRoot || inferred);
    const manifest = path.join(base, 'plugin.json');
    const stat = fs.lstatSync(manifest);
    if (!stat.isFile() || stat.size > MAX_PREFIX ||
        JSON.parse(fs.readFileSync(manifest, 'utf8')).name !== 'agy-workstream') return;
    const skills = path.join(base, 'skills');
    if (directory(skills) === skills) return skills;
  } catch { /* Not an installed Workstream plugin. */ }
}

interface Root {
  dir: string;
  boundaries: string[];
}

function readRoute(root: Root, name: string): SkillRoute | null {
  const pkg = directory(path.join(root.dir, name));
  if (path.basename(pkg) !== name || !root.boundaries.some((base) => inside(base, pkg))) return null;
  if (pkg.split(path.sep).includes('.system')) return null;
  const file = path.join(pkg, 'SKILL.md');
  if (!fs.lstatSync(file).isFile()) return null;
  const real = fs.realpathSync(file);
  if (path.dirname(real) !== pkg || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(real)) return null;
  const fd = fs.openSync(real, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return null;
    const buffer = Buffer.alloc(MAX_PREFIX);
    const count = fs.readSync(fd, buffer, 0, buffer.length, 0);
    let prefix = buffer.toString('utf8', 0, count);
    // The final partial line might only look like a closing marker.
    if (stat.size > count) prefix = prefix.slice(0, prefix.lastIndexOf('\n') + 1);
    const description = metadata(prefix, name);
    return description ? { name, description, path: real } : null;
  } finally {
    fs.closeSync(fd);
  }
}

interface RoutingOptions {
  worktreePath: string;
  provider: WorkerProvider;
  role: WorkerRole;
  taskTitle: string;
  skills?: string[];
  home?: string;
  pluginRoot?: string;
  expectedTarget?: string;
}

function roots(opts: RoutingOptions): Root[][] {
  const worktree = directory(opts.worktreePath);
  const levels = [['.agents', PROVIDER_DIR[opts.provider]].map((dir) => ({
    dir: path.join(worktree, dir, 'skills'), boundaries: [worktree],
  }))];
  try {
    const home = directory(opts.home ?? os.homedir());
    // Do not canonicalize the allowlist itself through potentially escaping links.
    const boundaries = GLOBAL_DIRS.map((dir) => path.join(home, dir, 'skills'));
    for (const dir of boundaries.slice(0, 2)) levels.push([{ dir, boundaries }]);
  } catch { /* No home directory. */ }
  const plugin = pluginSkills(opts.pluginRoot ?? process.env.PLUGIN_ROOT);
  if (plugin) levels.push([{ dir: plugin, boundaries: [plugin] }]);
  return levels;
}

// Stop at an incomplete tier: an unseen entry could shadow a lower copy
// or be a same-level conflict. Explicit requests never need an enumeration.
function packageNames(dir: string): string[] | null {
  const handle = fs.opendirSync(dir);
  const names: string[] = [];
  try {
    for (let i = 0; i < MAX_ENTRIES; i++) {
      const entry = handle.readSync();
      if (!entry) return names;
      if (SkillNameSchema.safeParse(entry.name).success) names.push(entry.name);
    }
    return handle.readSync() ? null : names;
  } finally {
    handle.closeSync();
  }
}

// A broken, disabled or ambiguous higher-level entry shadows lower copies.
// Explicit requests probe only the requested packages, even on very large roots.
function discover(opts: RoutingOptions, requested?: string[]): Map<string, SkillRoute> {
  const resolved = new Map<string, SkillRoute>();
  const seen = new Set<string>(['workstream']);
  for (const level of roots(opts)) {
    const candidates = new Map<string, SkillRoute | null>();
    for (const root of level) {
      try {
        const real = directory(root.dir);
        if (!root.boundaries.some((base) => inside(base, real))) continue;
        const names = requested ?? packageNames(real);
        if (!names) return resolved;
        for (const name of names) {
          if (seen.has(name)) continue;
          if (requested && !fs.lstatSync(path.join(real, name), { throwIfNoEntry: false })) continue;
          let route: SkillRoute | null = null;
          try { route = readRoute({ ...root, dir: real }, name); } catch { /* Reject this package. */ }
          const previous = candidates.get(name);
          candidates.set(name, previous === undefined || previous?.path === route?.path ? route : null);
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return resolved;
      }
    }
    // Stable tie order after score and source priority, independent of readdir.
    for (const name of [...candidates.keys()].sort()) {
      const route = candidates.get(name);
      seen.add(name);
      if (route) resolved.set(name, route);
    }
  }
  return resolved;
}

const COMMON = new Set([
  'the', 'and', 'for', 'with', 'from', 'this', 'that', 'use', 'using', 'add', 'fix', 'update', 'task',
  'review', 'research', 'implementation', 'verification', 'default', 'to', 'in', 'is', 'of', 'on', 'an', 'or',
]);

function keywords(text: string): Set<string> {
  const words = new Set<string>();
  for (const token of text.toLowerCase().match(/[a-z][a-z0-9]+|\p{Script=Han}+/gu) ?? []) {
    if (/^[a-z]/.test(token)) {
      if (!COMMON.has(token)) words.add(token);
    } else {
      const chars = Array.from(token);
      for (let i = 1; i < chars.length; i++) words.add(chars[i - 1] + chars[i]);
    }
  }
  return words;
}

function automatic(routes: Map<string, SkillRoute>, title: string, role: WorkerRole): SkillRoute[] {
  const words = keywords(title);
  const exact = new Set(title.toLowerCase().match(/[a-z0-9]+(?:-[a-z0-9]+)*/g));
  // Role breaks ties but cannot trigger a hint for an unrelated task.
  return [...routes.values()].map((route) => {
    const name = keywords(route.name);
    const description = keywords(route.description);
    let score = exact.has(route.name) && !COMMON.has(route.name) ? 100 : 0;
    for (const word of name) if (words.has(word)) score += 4;
    for (const word of description) if (words.has(word)) score += 2;
    if (score && route.name.split('-').includes(role)) score++;
    return { route, score };
  }).filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .map(({ route }) => route);
}

export function routeSkills(opts: RoutingOptions): SkillRoute[] {
  const requested = WorkerSkillsSchema.parse(opts.skills);
  if (requested?.length === 0) return [];
  try {
    const routes = discover(opts, requested);
    const candidates = requested
      ? requested.map((name) => routes.get(name))
      : automatic(routes, opts.taskTitle, opts.role);
    const limit = requested ? requested.length : ['research', 'review'].includes(opts.role) ? 2 : 3;
    const selected: SkillRoute[] = [];
    for (const route of candidates) {
      // Include the newline before Mandatory Rules in the byte budget.
      if (!route || Buffer.byteLength(renderSkillRoutes([...selected, route]).join('\n')) + 1 > MAX_BYTES) {
        if (requested) throw new Error(SKILLS_UNAVAILABLE);
        continue;
      }
      selected.push(route);
      if (selected.length === limit) break;
    }
    if (opts.expectedTarget && targetDigest(selected) !== opts.expectedTarget) throw new Error(SKILLS_UNAVAILABLE);
    return selected;
  } catch {
    if (requested) throw new Error(SKILLS_UNAVAILABLE);
    return [];
  }
}

// A restart must not silently resolve an explicit name to a different package.
function targetDigest(routes: SkillRoute[]): string {
  return createHash('sha256').update(JSON.stringify(routes.map((r) => r.path))).digest('hex');
}

// The private file doubles as the redaction context for this worker. Other
// MCP instances need the exact selected values, even after a skill is removed.
export function saveSkillIntent(file: string, skills: string[] | undefined, routes: SkillRoute[]): void {
  if (skills?.length === 0) return;
  const temp = file + '.' + randomUUID();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const target = skills ? targetDigest(routes) : undefined;
    const state = {
      version: 1, skills: skills ?? null, target,
      routes: routes.map((route) => ({ ...route, dirname: path.dirname(route.path) })),
    };
    fs.writeFileSync(temp, JSON.stringify(state), { flag: 'wx', mode: 0o600 });
    fs.renameSync(temp, file);
  } catch {
    try { fs.unlinkSync(temp); } catch { /* Temporary file was never created. */ }
    if (skills || routes.length || fs.existsSync(file)) throw new Error(SKILLS_UNAVAILABLE);
  }
}

export function readSkillIntent(file: string): Pick<RoutingOptions, 'skills' | 'expectedTarget'> {
  try {
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (state.version !== 1 || !('skills' in state)) throw new Error();
    if (state.skills === null) return {};
    if (typeof state.target !== 'string' || !state.target) throw new Error();
    return { skills: WorkerSkillsSchema.parse(state.skills), expectedTarget: state.target };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { skills: [] };
    throw new Error(SKILLS_UNAVAILABLE);
  }
}

// Keep the minimum length of whatWasImplemented even when it consisted
// entirely of a route. Redaction must also survive a second validation pass.
const REDACTED = '[Private worker skill routing information redacted.]';
const MASKED_NAME = '[redacted-skill]';
const IDENTIFIERS = new Set([
  'commitId', 'workerId', 'taskId', 'status', 'successState', 'provider', 'model', 'branchName',
  'prUrl', 'exitCode', 'timestamp', 'severity', 'type', 'role', 'id', 'sessionId', 'session_id', 'thread_id',
]);
const ROUTE_ROW = /\{"name":"[a-z0-9-]+","description":"(?:[^"\\]|\\.)*","path":"(?:[^"\\]|\\.)*[/\\]SKILL\.md"\}/g;
const VERDICT = /^([ \t]*VERDICT[ \t]*[:：][ \t]*(?:PASS|REJECT)\b)/i;

function escaped(value: string): string {
  return JSON.stringify(value).slice(1, -1);
}

function literal(value: string): string {
  return value.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
}

function variants(strings: string[]): string[] {
  return [...new Set(strings.flatMap((s) => [s, escaped(s)]))].sort((a, b) => b.length - a.length);
}

function distinctive(description: string): boolean {
  return Array.from(description).length >= 12 && /[\s\p{Script=Han}\p{P}]/u.test(description);
}

export class SkillRedactor {
  private readonly rows: Set<string>;
  private readonly pathsAndRows?: RegExp;
  private readonly prose?: RegExp;
  private readonly fragments: string[] = [];
  private readonly properties = new Map<string, string>();

  constructor(private readonly routes: SkillRoute[]) {
    this.rows = new Set(routes.map((r) => JSON.stringify({ name: r.name, description: r.description, path: r.path })));
    if (!routes.length) return;
    const paths = routes.flatMap((r) => [r.path, path.dirname(r.path)]);
    const phrases = routes.map((r) => r.description).filter(distinctive);
    const names = routes.map((r) => r.name).filter((n) => n.includes('-') || n.length >= 5);
    this.pathsAndRows = new RegExp([
      ...variants([...this.rows]).map(literal),
      ...variants(paths).map((s) => literal(s) + '(?![\\w-])'),
    ].join('|'), 'g');

    // Protect our own markers on repeated reads, even for a skill named "skill".
    const patterns = [literal(REDACTED), literal(MASKED_NAME)];
    patterns.push(...variants(phrases).map(literal));
    if (names.length) patterns.push('(?<![A-Za-z0-9_-])(' + names.map(literal).join('|') + ')(?![A-Za-z0-9_-])');
    this.prose = new RegExp(patterns.join('|'), 'g');
    this.fragments = variants([HEADER, GUIDANCE, ...this.rows, ...paths, ...phrases]);
    // Even short values identify a route when echoed as JSON properties.
    for (const { name, description } of routes) {
      for (const [key, value, marker] of [['name', name, MASKED_NAME], ['description', description, REDACTED]]) {
        const field = '"' + key + '":' + JSON.stringify(value);
        const replacement = '"' + key + '":' + JSON.stringify(marker);
        this.properties.set(field, replacement);
        this.properties.set(escaped(field), escaped(replacement));
      }
    }
  }

  static load(file: string): SkillRedactor {
    try {
      const { routes } = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(routes) && routes.length <= 5 && routes.every((r) =>
        SkillNameSchema.safeParse(r.name).success && typeof r.description === 'string' && r.description &&
        typeof r.path === 'string' && path.isAbsolute(r.path) && path.dirname(r.path) === r.dirname
      )) return new SkillRedactor(routes);
    } catch { /* Disabled and legacy workers need only exact block recognition. */ }
    return new SkillRedactor([]);
  }

  restore(file: string, skills: string[] | undefined): void {
    saveSkillIntent(file, skills, this.routes);
  }

  private isRow(row: string): boolean {
    if (this.rows.size) return this.rows.has(row);
    try { return path.isAbsolute(JSON.parse(row).path); } catch { return false; }
  }

  private redactLine(line: string, command: boolean): string {
    if (!command && (line.trim() === HEADER || line.trim() === GUIDANCE)) return REDACTED;
    if (!this.pathsAndRows) {
      return line.replace(ROUTE_ROW, (row) => this.isRow(row) ? REDACTED : row);
    }
    const clean = line.replace(this.pathsAndRows, REDACTED);
    if (command) return clean;

    const verdict = VERDICT.exec(clean)?.[0] ?? '';
    let body = clean.slice(verdict.length);
    if (body.includes('"')) {
      for (const [field, replacement] of this.properties) body = body.replaceAll(field, replacement);
    }
    for (const { path: file } of this.routes) {
      const root = path.dirname(path.dirname(file)) + path.sep;
      const at = body.lastIndexOf(root);
      if (at !== -1 && file.startsWith(body.slice(at))) body = body.slice(0, at) + REDACTED;
    }
    return verdict + body.replace(this.prose!, (match, name) => {
      if (match === REDACTED || match === MASKED_NAME) return match;
      return typeof name === 'string' ? MASKED_NAME : REDACTED;
    });
  }

  private text(text: string, command = false): string {
    return text.split('\n').map((line) => this.redactLine(line, command)).join('\n');
  }

  // A delta can be wholly inside a value. A cumulative snapshot can have
  // arbitrary prose before a partial route, directory or JSON prefix.
  private partial(text: string): boolean {
    if (!text || !this.routes.length) return false;
    if (this.routes.some((r) => text === r.description || text === r.name)) return false;
    let end = text.length;
    while (end && /["'’”\])}\s.…]/u.test(text[end - 1])) end--;
    const unquoted = text.slice(0, end);
    return this.fragments.some((value) => {
      if (value.includes(text)) return true;
      // Check every matching start in the bounded tail. For example both
      // /private/var/... and the package /private-echo can start with /pri.
      const prefix = value.slice(0, 4);
      let start = unquoted.indexOf(prefix, Math.max(0, unquoted.length - value.length));
      while (start >= 0) {
        if (value.startsWith(unquoted.slice(start))) return true;
        start = unquoted.indexOf(prefix, start + 1);
      }
      return false;
    });
  }

  // Handoffs and CLI events share field rules. Inspect whole values before
  // an adapter truncates its display activity. Only incomplete deltas need
  // withholding; complete events keep their structure and surrounding prose.
  private serialize(value: unknown, streamed: boolean, embedded = false): string | null {
    let partial = false;
    const redactor = this;
    const result = JSON.stringify(value, function (key, item) {
      if (IDENTIFIERS.has(key)) return item;
      if (typeof item?.path === 'string' && typeof item.name === 'string' &&
          typeof item.description === 'string' && Object.keys(item).length === 3) {
        const row = JSON.stringify({ name: item.name, description: item.description, path: item.path });
        if (redactor.isRow(row) && /[/\\]SKILL\.md$/.test(item.path)) return REDACTED;
      }
      if (typeof item !== 'string') return item;
      // A verification record is evidence. CLI display fields (including an
      // item.command activity) still need the normal public-text policy.
      if (key === 'command' && 'exitCode' in this && 'observation' in this) return redactor.text(item, true);
      if (key === 'name' && redactor.routes.some((r) => r.name === item)) return MASKED_NAME;
      if (key === 'description' && !this.severity && redactor.routes.some((r) => r.description === item)) return REDACTED;

      // The four CLIs can wrap the handoff in a JSON string. Apply the same
      // field rules inside that envelope instead of treating it as prose.
      if (!embedded && item.includes('"whatWasImplemented"') && item.trimStart().startsWith('{')) {
        try {
          const nested = JSON.parse(item);
          if (nested.handoff) return redactor.serialize(nested, false, true);
        } catch { /* A partial message is handled below. */ }
      }
      const clean = redactor.text(item);
      if (streamed && redactor.partial(clean)) partial = true;
      // Long names can shrink a valid submission below the schema minimum.
      // Preserve the token and the original validation gate on the stored copy.
      if (key === 'whatWasImplemented' && item.length >= 50 && clean.length < 50) {
        return clean.padEnd(50);
      }
      return clean;
    });
    return partial ? null : result;
  }

  event(line: string): string | null {
    if (!this.routes.length && !line.includes(HEADER) && !line.includes(GUIDANCE) &&
        !line.includes('SKILL.md')) return line;
    let event;
    try { event = JSON.parse(line); } catch {
      const clean = this.text(line);
      return this.partial(clean) ? null : clean;
    }
    const streamed = ['message_update', 'message_end', 'content_block_delta'].includes(event?.type);
    try {
      return this.serialize(event, streamed);
    } catch {
      // An excessively nested CLI event may exceed the serializer stack.
      return null;
    }
  }

  handoff<T extends HandoffRecord | null>(record: T): T {
    if (!record) return record;
    return JSON.parse(this.serialize(record, false)!);
  }
}

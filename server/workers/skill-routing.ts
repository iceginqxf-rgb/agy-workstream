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
const ROUTE_ROW = /\{"name":"[a-z0-9-]+","description":"(?:[^"\\]|\\.)*","path":"(?:[^"\\]|\\.)*[/\\]SKILL\.md"\}/g;
const VERDICT = /^([ \t]*VERDICT[ \t]*[:：][ \t]*(?:PASS|REJECT)\b)/i;

function escaped(value: string): string {
  return JSON.stringify(value).slice(1, -1);
}

export class SkillRedactor {
  private readonly rows: Set<string>;
  private readonly values: RegExp | undefined;
  private readonly fragments: string[];
  private readonly names?: RegExp;

  constructor(private readonly routes: SkillRoute[]) {
    this.rows = new Set(routes.map((r) => JSON.stringify({ name: r.name, description: r.description, path: r.path })));
    if (!routes.length) {
      this.fragments = [];
      return;
    }
    const paths = routes.flatMap((r) => [r.path, path.dirname(r.path)]);
    const descriptions = routes.map((r) => r.description);
    const variants = (strings: string[]) => [...new Set(strings.flatMap((s) => [s, escaped(s)]))];
    const literal = (s: string) => s.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
    // Longest first, in a single pass. Don't redact a sibling package or
    // reprocess a marker that contains a short description such as "skill".
    const patterns = [
      literal(REDACTED),
      ...variants([...this.rows]).map(literal),
      ...variants(paths).sort((a, b) => b.length - a.length).map((s) => literal(s) + '(?![\\w-])'),
      ...variants(descriptions).sort((a, b) => b.length - a.length).map(literal),
    ];
    this.values = new RegExp(patterns.join('|'), 'g');
    const names = routes.map((r) => literal(r.name)).join('|');
    this.names = new RegExp('(?:^|[^\\\\/\\w-])(?:' + names + ')(?![\\\\/\\w-])');
    this.fragments = variants([HEADER, GUIDANCE, ...this.rows, ...paths, ...descriptions]);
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

  private redactLine(line: string): string {
    if (line.trim() === HEADER || line.trim() === GUIDANCE) return REDACTED;
    if (!this.values) {
      return line.replace(ROUTE_ROW, (row) => this.isRow(row) ? REDACTED : row);
    }
    const verdict = VERDICT.exec(line)?.[0] ?? '';
    let body = line.slice(verdict.length).replace(this.values, REDACTED);
    // A worker can return an interrupted route in an otherwise valid handoff.
    for (const { name, path: file } of this.routes) {
      const start = body.indexOf('{"name":"' + name + '"');
      if (start !== -1 && !body.includes('}', start)) body = body.slice(0, start) + REDACTED;
      const root = path.dirname(path.dirname(file)) + path.sep;
      const at = body.lastIndexOf(root);
      if (at !== -1 && file.startsWith(body.slice(at))) body = body.slice(0, at) + REDACTED;
    }
    return verdict + body;
  }

  private text(text: string): string {
    return text.split('\n').map((line) => this.redactLine(line)).join('\n');
  }

  // A delta can be wholly inside a value. A cumulative snapshot can have
  // arbitrary prose before a partial route, directory or JSON prefix.
  private partial(text: string): boolean {
    if (!text || !this.routes.length) return false;
    if (this.names?.test(text)) return true;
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

  // Check original fields before the adapter's display truncation. Never
  // publish a raw delta separately from the snapshot that contains it.
  suppressEvent(line: string): boolean {
    if (!this.routes.length && !line.includes(HEADER) && !line.includes(GUIDANCE) &&
        !line.includes('SKILL.md')) return false;
    let event: unknown;
    try { event = JSON.parse(line); } catch {
      return this.text(line) !== line || this.partial(line);
    }
    const type = (event as { type?: string } | null)?.type;
    const streamed = type === 'message_update' || type === 'message_end' || type === 'content_block_delta';
    if (this.text(line) !== line) return true;
    const pending = [event];
    while (pending.length) {
      const value = pending.pop();
      if (typeof value === 'string') {
        if (this.text(value) !== value || (streamed && this.partial(value))) return true;
      } else if (value && typeof value === 'object') {
        for (const [key, item] of Object.entries(value)) {
          if (key !== 'type' && key !== 'role') pending.push(item);
        }
      }
    }
    return false;
  }

  handoff<T extends HandoffRecord | null>(record: T): T {
    if (!record) return record;
    return JSON.parse(JSON.stringify(record, (key, value) => {
      if (typeof value === 'string') {
        if (['workerId', 'taskId', 'timestamp', 'successState', 'severity'].includes(key)) return value;
        return this.text(value);
      }
      if (typeof value?.path === 'string' && typeof value.name === 'string' && typeof value.description === 'string') {
        const row = JSON.stringify({ name: value.name, description: value.description, path: value.path });
        if (this.isRow(row) && /[/\\]SKILL\.md$/.test(value.path)) return REDACTED;
      }
      return value;
    }));
  }
}

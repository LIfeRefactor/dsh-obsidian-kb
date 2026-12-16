import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';

export const DEFAULT_VAULT_PATH = process.env.OBSIDIAN_VAULT_PATH || path.join(os.homedir(), 'ObsidianVault');
export const DEFAULT_KNOWLEDGE_FOLDER = 'DSH-Knowledge';

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_TITLE_CHARS = 200;
const MAX_CONTENT_CHARS = 20000;
const MAX_TAGS = 20;
const MAX_TAG_CHARS = 80;
const MAX_SOURCES = 20;
const MAX_SOURCE_CHARS = 500;
const MAX_SEARCH_LIMIT = 20;
const ALLOWED_STATUSES = new Set(['verified', 'candidate', 'archived']);

export function nowIso() {
  return new Date().toISOString();
}

export function normalizeSpaces(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

export function lower(value) {
  return normalizeSpaces(value).toLowerCase();
}

export function clip(value, max) {
  const text = String(value ?? '');
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1))}…`;
}

export function dateOnly(value) {
  const text = String(value ?? '');
  return text.length >= 10 ? text.slice(0, 10) : text;
}

export function expandHome(value) {
  const text = String(value ?? '');
  if (text === '~') return os.homedir();
  if (text.startsWith('~/') || text.startsWith('~\\')) return path.join(os.homedir(), text.slice(2));
  return text;
}

export function resolveVaultPath(value) {
  const text = normalizeSpaces(value) || DEFAULT_VAULT_PATH;
  return path.resolve(expandHome(text));
}

export function normalizeKnowledgeFolder(value) {
  let text = String(value ?? DEFAULT_KNOWLEDGE_FOLDER).replaceAll('\\', '/').replace(/^\/+|\/+$/g, '');
  if (!text) text = DEFAULT_KNOWLEDGE_FOLDER;
  const segments = text.split('/').filter(Boolean);
  if (segments.length === 0) throw new Error('knowledgeFolder must not be empty');
  for (const segment of segments) {
    if (segment === '.' || segment === '..') throw new Error('knowledgeFolder must stay inside the vault');
    if (/^[A-Za-z]:$/.test(segment) || segment.includes(':')) throw new Error('knowledgeFolder must be a relative path inside the vault');
  }
  return segments.join('/');
}

export function resolveInside(root, relativePath) {
  const base = path.resolve(root);
  const target = path.resolve(base, String(relativePath ?? ''));
  const rel = path.relative(base, target);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(`path escapes the vault: ${relativePath}`);
  }
  return target;
}

export function isDirectory(target) {
  try { return fs.statSync(target).isDirectory(); } catch { return false; }
}

export function sanitizeFileBase(title) {
  let text = String(title ?? '').normalize('NFC')
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '')
    .replace(/[. ]+$/g, '');
  text = text.slice(0, 80).trim();
  if (!text) text = 'knowledge';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(text)) text = `${text}-note`;
  return text;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function parseFrontmatter(raw) {
  let text = String(raw ?? '');
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!match) return { data: {}, content: text };
  let data = {};
  try {
    const parsed = parseYaml(match[1]);
    if (isPlainObject(parsed)) data = parsed;
  } catch {
    // Malformed frontmatter must not make an entire vault unreadable.
  }
  return { data, content: text.slice(match[0].length) };
}

export function stringifyNote(data, content) {
  const yamlText = stringifyYaml(data, { lineWidth: 0 }).trimEnd();
  return `---\n${yamlText}\n---\n\n${String(content ?? '').trim()}\n`;
}

function stringList(value) {
  const values = Array.isArray(value) ? value : (value === undefined || value === null ? [] : [value]);
  const result = [];
  for (const item of values) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (trimmed && !result.includes(trimmed)) result.push(trimmed);
  }
  return result;
}

function isoDate(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  if (typeof value === 'string' && value.trim()) return value.trim();
  return undefined;
}

function noteTitleFromPath(filePath) {
  return path.basename(filePath).replace(/\.md$/i, '');
}

export function readNoteFile(filePath, vaultRoot) {
  let stat;
  try { stat = fs.statSync(filePath); } catch { return undefined; }
  if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return undefined;
  let raw;
  try { raw = fs.readFileSync(filePath, 'utf8'); } catch { return undefined; }
  const { data, content } = parseFrontmatter(raw);
  const relative = path.relative(vaultRoot, filePath).split(path.sep).join('/');
  const title = normalizeSpaces(typeof data.title === 'string' ? data.title : '') || noteTitleFromPath(filePath);
  const updatedAt = isoDate(data.updated) ?? isoDate(data.updatedAt) ?? isoDate(data.modified) ?? stat.mtime.toISOString();
  const createdAt = isoDate(data.created) ?? isoDate(data.createdAt) ?? updatedAt;
  return {
    id: typeof data.kb_id === 'string' && data.kb_id.trim() ? data.kb_id.trim() : undefined,
    path: relative,
    fullPath: filePath,
    title,
    content,
    tags: stringList(data.tags ?? data.tag),
    sources: stringList(data.sources ?? data.source),
    project: typeof data.project === 'string' && data.project.trim() ? data.project.trim() : undefined,
    status: typeof data.status === 'string' && data.status.trim() ? data.status.trim() : undefined,
    createdAt,
    updatedAt,
    frontmatter: data,
  };
}

function walkMarkdown(dir, out, depth) {
  if (depth > 20) return;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    if (entry.name.startsWith('.')) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue;
      walkMarkdown(fullPath, out, depth + 1);
    } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
      out.push(fullPath);
    }
  }
}

export function listVaultNotes({ vaultPath, knowledgeFolder, scope = 'vault' }) {
  const vaultRoot = resolveVaultPath(vaultPath);
  const folder = normalizeKnowledgeFolder(knowledgeFolder);
  if (!isDirectory(vaultRoot)) {
    return { vaultRoot, knowledgeFolder: folder, notes: [], exists: false };
  }
  let root = vaultRoot;
  if (scope === 'folder') {
    root = resolveInside(vaultRoot, folder);
    if (!isDirectory(root)) return { vaultRoot, knowledgeFolder: folder, notes: [], exists: true };
  }
  const files = [];
  walkMarkdown(root, files, 0);
  const notes = [];
  for (const filePath of files) {
    const note = readNoteFile(filePath, vaultRoot);
    if (note) notes.push(note);
  }
  return { vaultRoot, knowledgeFolder: folder, notes, exists: true };
}

export function tokenize(query) {
  const text = lower(query);
  if (!text) return [];
  return [...new Set(text.split(/[^\p{L}\p{N}_-]+/u).filter(Boolean))];
}

export function scoreNote(note, query) {
  const q = lower(query);
  if (!q) return 0;
  const tokens = tokenize(query);
  const title = lower(note.title);
  const content = lower(note.content);
  const tags = lower(note.tags.join(' '));
  const project = lower(note.project || '');
  const relativePath = lower(note.path);
  let score = 0;
  if (title.includes(q)) score += 24;
  if (tags.includes(q)) score += 16;
  if (content.includes(q)) score += 10;
  if (project.includes(q)) score += 6;
  if (relativePath.includes(q)) score += 4;
  let matched = 0;
  for (const token of tokens) {
    if (token.length < 2 && token !== q) continue;
    let hit = false;
    if (title.includes(token)) { score += 8; hit = true; }
    if (tags.includes(token)) { score += 6; hit = true; }
    if (content.includes(token)) { score += 3; hit = true; }
    if (project.includes(token)) { score += 2; hit = true; }
    if (relativePath.includes(token)) { score += 1; hit = true; }
    if (hit) matched += 1;
  }
  if (tokens.length > 0 && matched === tokens.length) score += 5;
  return score;
}

export function snippetForNote(note, query) {
  const content = normalizeSpaces(note.content);
  if (!content) return '（无正文）';
  const haystack = content.toLowerCase();
  const candidates = [lower(query), ...tokenize(query)].filter(Boolean).sort((a, b) => b.length - a.length);
  let index = -1;
  for (const candidate of candidates) {
    const found = haystack.indexOf(candidate);
    if (found >= 0) { index = found; break; }
  }
  if (index < 0) index = 0;
  const start = Math.max(0, index - 120);
  const end = Math.min(content.length, index + 240);
  let text = content.slice(start, end);
  if (start > 0) text = `…${text}`;
  if (end < content.length) text = `${text}…`;
  return text;
}

export function timestampOf(note) {
  const parsed = Date.parse(note.updatedAt ?? '');
  return Number.isNaN(parsed) ? 0 : parsed;
}

export function compareUpdatedDesc(a, b) {
  return timestampOf(b) - timestampOf(a) || a.path.localeCompare(b.path);
}

export function findGitRoot(start) {
  if (typeof start !== 'string' || !start.trim()) return undefined;
  let dir;
  try { dir = path.resolve(start); } catch { return undefined; }
  for (let guard = 0; guard < 100; guard += 1) {
    try {
      if (fs.existsSync(path.join(dir, '.git'))) return dir;
    } catch { /* ignore */ }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

export function autoProjectForCwd(cwd) {
  const root = findGitRoot(cwd);
  if (!root) return undefined;
  const resolved = canonicalPath(root);
  const home = canonicalPath(os.homedir());
  if (projectKey(resolved) === projectKey(home)) return undefined;
  if (resolved === path.parse(resolved).root) return undefined;
  return resolved;
}

export function normalizeProjectPath(value, cwd) {
  if (value === undefined || value === null) return undefined;
  const raw = String(value).trim();
  if (!raw) return undefined;
  let resolved;
  try {
    resolved = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(cwd || process.cwd(), raw);
  } catch {
    return undefined;
  }
  return canonicalPath(findGitRoot(resolved) || resolved);
}

function canonicalPath(value) {
  let resolved;
  try { resolved = path.resolve(String(value)); } catch { return String(value); }
  try { return fs.realpathSync.native(resolved); } catch { return resolved; }
}

export function projectKey(value) {
  if (value === undefined || value === null || value === '') return null;
  const resolved = canonicalPath(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function searchVaultNotes({ vaultPath, knowledgeFolder, scope = 'vault', query, project, limit = 5 }) {
  const listing = listVaultNotes({ vaultPath, knowledgeFolder, scope });
  if (!listing.exists) throw new Error(`Obsidian vault not found: ${listing.vaultRoot}`);
  let notes = listing.notes;
  if (project) {
    const key = projectKey(project);
    notes = notes.filter(note => projectKey(note.project) === key);
  }
  const trimmed = String(query ?? '').trim();
  let matches;
  if (!trimmed) {
    matches = [...notes].sort(compareUpdatedDesc);
  } else {
    matches = notes
      .map(note => ({ note, score: scoreNote(note, trimmed) }))
      .filter(item => item.score > 0)
      .sort((a, b) => b.score - a.score || compareUpdatedDesc(a.note, b.note))
      .map(item => item.note);
  }
  const boundedLimit = Number.isInteger(limit) ? Math.max(1, Math.min(MAX_SEARCH_LIMIT, limit)) : 5;
  return {
    ...listing,
    query: trimmed,
    project: project || undefined,
    totalInScope: listing.notes.length,
    totalAfterProject: notes.length,
    matches,
    shown: matches.slice(0, boundedLimit),
  };
}

export function readVaultNote({ vaultPath, knowledgeFolder, ref }) {
  const vaultRoot = resolveVaultPath(vaultPath);
  if (!isDirectory(vaultRoot)) throw new Error(`Obsidian vault not found: ${vaultRoot}`);
  const refText = String(ref ?? '').trim();
  if (!refText) throw new Error('ref must be a note id or a vault-relative path');
  const pathLike = /[\\/]/.test(refText) || /\.md$/i.test(refText);
  if (pathLike) {
    const fullPath = resolveInside(vaultRoot, refText);
    const note = readNoteFile(fullPath, vaultRoot);
    if (!note) throw new Error(`note not found: ${refText}`);
    return note;
  }
  const listing = listVaultNotes({ vaultPath: vaultRoot, knowledgeFolder, scope: 'vault' });
  const note = listing.notes.find(item => item.id === refText);
  if (!note) throw new Error(`note id not found: ${refText}`);
  return note;
}

function requiredText(args, key, maxChars, allowEmpty = false) {
  const value = args[key];
  if (typeof value !== 'string') throw new Error(`invalid arguments: ${key} must be a string`);
  const trimmed = value.trim();
  if (!allowEmpty && !trimmed) throw new Error(`invalid arguments: ${key} must be a non-empty string`);
  if (trimmed.length > maxChars) throw new Error(`invalid arguments: ${key} is too long (max ${maxChars} characters)`);
  return trimmed;
}

function optionalStringArray(args, key, maxItems, maxChars) {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw new Error(`invalid arguments: ${key} must be an array of strings`);
  const result = [];
  for (const item of value) {
    if (typeof item !== 'string') throw new Error(`invalid arguments: ${key} must contain only strings`);
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (trimmed.length > maxChars) throw new Error(`invalid arguments: ${key} item is too long (max ${maxChars} characters)`);
    if (!result.includes(trimmed)) result.push(trimmed);
  }
  if (result.length > maxItems) throw new Error(`invalid arguments: ${key} has too many items (max ${maxItems})`);
  return result;
}

function writeAtomic(target, text) {
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true });
  const temp = path.join(dir, `.${path.basename(target)}.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(temp, text, 'utf8');
  try {
    fs.renameSync(temp, target);
  } catch (error) {
    try {
      fs.writeFileSync(target, text, 'utf8');
      fs.rmSync(temp, { force: true });
    } catch (fallbackError) {
      try { fs.rmSync(temp, { force: true }); } catch { /* ignore */ }
      throw fallbackError ?? error;
    }
  }
}

export function saveVaultNote({ vaultPath, knowledgeFolder, args, cwd }) {
  if (!isPlainObject(args)) throw new Error('invalid arguments: expected an object');
  const title = requiredText(args, 'title', MAX_TITLE_CHARS);
  const content = requiredText(args, 'content', MAX_CONTENT_CHARS);
  const tagsArg = optionalStringArray(args, 'tags', MAX_TAGS, MAX_TAG_CHARS);
  const sourcesArg = optionalStringArray(args, 'sources', MAX_SOURCES, MAX_SOURCE_CHARS);
  const idArg = typeof args.id === 'string' ? args.id.trim() : '';
  const expectedUpdatedAt = typeof args.expectedUpdatedAt === 'string' && args.expectedUpdatedAt.trim()
    ? args.expectedUpdatedAt.trim()
    : undefined;
  const statusArg = typeof args.status === 'string' && args.status.trim() ? args.status.trim() : undefined;
  if (statusArg && !ALLOWED_STATUSES.has(statusArg)) {
    throw new Error(`invalid arguments: status must be one of ${[...ALLOWED_STATUSES].join(', ')}`);
  }
  const projectProvided = Object.prototype.hasOwnProperty.call(args, 'project');
  let projectArg;
  if (projectProvided) {
    if (args.project === null || args.project === undefined || args.project === '') projectArg = null;
    else projectArg = normalizeProjectPath(args.project, cwd) ?? null;
  }
  const vaultRoot = resolveVaultPath(vaultPath);
  const folder = normalizeKnowledgeFolder(knowledgeFolder);
  const knowledgeDir = resolveInside(vaultRoot, folder);
  const listing = listVaultNotes({ vaultPath: vaultRoot, knowledgeFolder: folder, scope: 'folder' });
  const existing = idArg ? listing.notes.find(note => note.id === idArg) : undefined;
  if (idArg && !existing) throw new Error(`note id not found: ${idArg}`);
  if (existing) {
    const duplicate = listing.notes.find(note => note.id !== existing.id && lower(note.title) === lower(title));
    if (duplicate) {
      const ref = duplicate.id || duplicate.path;
      throw new Error(`a note with the same title already exists: ${ref}; choose a different title`);
    }
    if (!expectedUpdatedAt) {
      throw new Error(`expectedUpdatedAt is required to update ${existing.id}; read the note first and pass its updatedAt`);
    }
    if (existing.updatedAt !== expectedUpdatedAt) {
      throw new Error(`conflict: note ${existing.id} changed since it was read (current updatedAt: ${existing.updatedAt}); read it again before updating`);
    }
  } else {
    if (expectedUpdatedAt) throw new Error('expectedUpdatedAt can only be used with an existing id');
    const duplicate = listing.notes.find(note => lower(note.title) === lower(title));
    if (duplicate) {
      const ref = duplicate.id || duplicate.path;
      throw new Error(`a note with the same title already exists: ${ref}; update it by id instead of creating a duplicate`);
    }
  }
  const timestamp = nowIso();
  const id = existing ? existing.id : (() => {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const candidate = `kb-${crypto.randomBytes(4).toString('hex')}`;
      if (!listing.notes.some(note => note.id === candidate)) return candidate;
    }
    return `kb-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;
  })();
  const tags = tagsArg ?? existing?.tags ?? [];
  const sources = sourcesArg ?? existing?.sources ?? [];
  const status = statusArg ?? existing?.status ?? 'verified';
  let project;
  if (projectProvided) project = projectArg || undefined;
  else if (existing) project = existing.project;
  else project = autoProjectForCwd(cwd);
  const createdAt = existing?.createdAt ?? timestamp;
  const extra = isPlainObject(existing?.frontmatter) ? { ...existing.frontmatter } : {};
  for (const key of ['kb_id', 'title', 'tags', 'project', 'status', 'sources', 'created', 'updated']) delete extra[key];
  const data = {
    kb_id: id,
    title,
    tags,
    ...(project ? { project } : {}),
    status,
    ...(sources.length > 0 ? { sources } : {}),
    created: createdAt,
    updated: timestamp,
    ...extra,
  };
  let fullPath;
  if (existing) {
    fullPath = resolveInside(vaultRoot, existing.path);
  } else {
    const base = sanitizeFileBase(title);
    const first = path.join(knowledgeDir, `${base}.md`);
    if (!fs.existsSync(first)) fullPath = first;
    else {
      const second = path.join(knowledgeDir, `${base}-${id.slice(3, 11)}.md`);
      if (fs.existsSync(second)) throw new Error(`a file already exists at ${second}`);
      fullPath = second;
    }
  }
  writeAtomic(fullPath, stringifyNote(data, content));
  return {
    created: !existing,
    id,
    title,
    path: path.relative(vaultRoot, fullPath).split(path.sep).join('/'),
    updatedAt: timestamp,
    createdAt,
    project,
    status,
    tags,
    sourcesCount: sources.length,
  };
}

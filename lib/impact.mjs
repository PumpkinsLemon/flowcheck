import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { posix as path } from 'node:path';
import { matchesGlob, join } from 'node:path';

const exec = promisify(execFile);
const extensions =
  'js jsx ts tsx cjs mjs vue svelte astro html css scss less json toml yaml yml py java kt sql prisma xml wxml wxss'.split(
    ' ',
  );
const safe = (f) =>
  f &&
  !path.isAbsolute(f) &&
  !f.split('/').includes('..') &&
  !/[\x00-\x1f]|(^|\/)(?:\.env|\.git\/|secrets?\b|credentials?\b|\.flowcheck\/|node_modules\/)|\.(?:key|pem|sqlite|db)$/i.test(
    f,
  );
const sourceFile = (f) =>
  safe(f) &&
  path.basename(f) !== 'flowcheck.json' &&
  extensions.includes(path.extname(f).slice(1)) &&
  !/(^|\/)(dist|build|coverage|vendor|target|\.next|\.venv|__pycache__)\//.test(f) &&
  !/(package-lock|pnpm-lock)/.test(f);
const unique = (a) => [...new Set(a)];
const methods = 'GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS';

export function normalizedPath(raw) {
  const value = raw
    .replace(/^https?:\/\/[^/]+/, '')
    .split(/[?#]/)[0]
    .replace(/\/+/g, '/')
    .replace(/\/$/, '');
  return (value || '/')
    .split('/')
    .map((segment) =>
      /^(?:\$\{[^}]*\}|\{[^}]*\}|:\w+|<[^>]+>|\[\w+\]|\d+)$/.test(segment) ? ':id' : segment,
    )
    .join('/');
}
export function httpKey(method, route) {
  return method.toUpperCase() + ' ' + normalizedPath(route);
}
function kind(file) {
  if (/(^|\/)(__tests__|test|tests|spec|e2e)\/|\.(?:spec|test)\.|Test\.java$|test_.*\.py$/.test(file))
    return 'test';
  if (/\.(sql|prisma)$|(?:^|\/)(?:db|migrations?)\//.test(file)) return 'database';
  if (
    /(^|\/)(pages?|views?|screens?|web|frontend|client|components?|app\/[^/]+\/page)\//i.test(file) ||
    /\.(vue|jsx|tsx|html|svelte|astro|wxml)$/.test(file)
  )
    return 'frontend';
  if (
    /\.(py|java|kt)$|(?:^|\/)(backend|server|api|services?|controllers?|routers?|repositories|models)\//i.test(
      file,
    )
  )
    return 'backend';
  return 'shared';
}

function moduleRefs(text, file, known, classes) {
  const refs = new Set(),
    dir = path.dirname(file);
  const add = (name) => {
    if (known.has(name) && name !== file) refs.add(name);
  };
  const resolve = (stem) => {
    if (known.has(stem)) {
      add(stem);
      return;
    }
    for (const e of extensions) {
      const direct = stem + '.' + e,
        index = stem + '/index.' + e;
      if (known.has(direct)) {
        add(direct);
        return;
      }
      if (known.has(index)) {
        add(index);
        return;
      }
    }
    add(stem + '/__init__.py');
  };
  for (const [, ref] of text.matchAll(
    /(?:\bfrom\s*|\bimport\s*(?:\(\s*)?|\brequire\(\s*|(?:src|href)\s*=\s*|@import\s*)["']([^"'\n]+)["']/g,
  )) {
    const raw = ref.split(/[?#]/)[0];
    if (raw.includes('://') || raw.startsWith('//')) continue;
    const stems = /^[@~]\//.test(raw)
      ? [
          'src/' + raw.slice(2),
          raw.slice(2),
          ...dir.split('/').map(
            (_, i) =>
              dir
                .split('/')
                .slice(0, i + 1)
                .join('/') +
              '/src/' +
              raw.slice(2),
          ),
        ]
      : [path.join(dir, raw), raw.replace(/^\//, '')];
    for (const stem of stems) {
      resolve(stem);
      if (/\.js$/.test(stem)) resolve(stem.slice(0, -3));
    }
  }
  for (const [, literal] of text.matchAll(/["']([\w./-]+\.\w{2,6})["']/g)) add(literal);
  if (file.endsWith('.py')) {
    for (const [, dots, mod, targets] of text.matchAll(
      /^\s*(?:from\s+|import\s+)(\.*)([\w.]*)(?:\s+import\s+([^\n#]+))?/gm,
    )) {
      const rel = mod.replaceAll('.', '/');
      const bases = dots
        ? [path.join(dir, '../'.repeat(dots.length - 1), rel)]
        : [rel, path.join(dir, rel), path.join('src', rel)];
      for (const base of bases) {
        resolve(base);
        for (const symbol of targets?.match(/\b\w+\b/g) ?? []) resolve(path.join(base, symbol));
      }
    }
  }
  if (/\.(java|kt)$/.test(file)) {
    for (const name of unique(text.match(/\b[A-Z][\w$]*\b/g) ?? [])) {
      for (const origin of classes.get(name) ?? []) add(origin);
    }
    for (const [, name] of text.matchAll(/^\s*import\s+([\w.]+);?/gm)) {
      const literal = name.replaceAll('.', '/');
      for (const match of known)
        if (match.endsWith('/' + literal + '.java') || match === literal + '.java') add(match);
    }
  }
  return [...refs];
}

// A conservative, file-level graph. Paths and table names are evidence, never commands.
export function signals(text, file) {
  const routes = new Set(),
    tables = new Set();
  function route(method, raw) {
    const p = normalizedPath(raw);
    if (!p.startsWith('/') || p === '/' || p.length > 180 || /token|secret|password|[\r\n]/i.test(p))
      return;
    routes.add(httpKey(method, p));
  }
  const prefix =
    text.match(/(?:@RequestMapping|@Controller)\s*\(\s*(?:(?:path|value)\s*=\s*)?["']([^"']+)/)?.[1] ??
    text.match(/(?:APIRouter|Blueprint)\([^)]*(?:prefix|url_prefix)\s*=\s*["']([^"']+)/)?.[1] ??
    '';
  const known = new Set();
  const add = (method, raw, base = '') => {
    known.add(raw);
    route(method, base && !raw.startsWith(base + '/') ? '/' + base + '/' + raw : raw);
  };
  for (const [, method, raw = ''] of text.matchAll(
    /@(Get|Post|Put|Patch|Delete)(?:Mapping)?\b(?:\s*\(\s*(?:(?:value|path)\s*=\s*)?["']([^"'\n]*)["'])?/g,
  ))
    add(method, raw, prefix);
  for (const [, receiver, method, raw] of text.matchAll(
    /(@?[\w.]+)\.(get|post|put|patch|delete|head|options)\s*\(\s*["'`]([^"'`\n]+)["'`]/gi,
  )) {
    if (raw.startsWith('/') || /^https?:/.test(raw))
      add(method, raw, receiver.startsWith('@') ? prefix : '');
  }
  for (const [, raw, opts] of text.matchAll(/\bfetch\s*\(\s*["'`]([^"'`\n]+)["'`]([^)]{0,500})/g)) {
    const method =
      opts.match(/\bmethod\s*:\s*["'](\w+)["']/i)?.[1] ?? (opts.trim().startsWith(',') ? '*' : 'GET');
    add(method, raw);
  }
  for (const [, raw, attrs] of text.matchAll(/@\w+\.route\(\s*["']([^"']+)["']([^)]*)\)/g)) {
    for (const m of attrs.match(new RegExp(methods, 'gi')) ?? ['GET']) add(m, raw, prefix);
  }
  for (const [, raw] of text.matchAll(
    /["'`](\/(?:api|graphql|v\d+)(?:\/[a-zA-Z0-9_.:{}$<>\[\]-]+)*)["'`?#]/g,
  )) {
    if (!known.has(raw) && raw !== prefix) route('*', raw);
  }
  const tableRegex =
    /(?:\b(?:FROM|JOIN|UPDATE|INTO|(?:CREATE|ALTER|DROP)\s+TABLE)\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?|@(?:Table|TableName)\s*\(\s*(?:name\s*=\s*)?|__tablename__\s*=\s*|@@map\(\s*|(?:\.from|\.table)\(\s*)["'`\[]?([a-zA-Z_][\w.]*)/gi;
  const sqlText = text
    .replace(/^\s*from\s+[.\w]+\s+import.*$/gm, '')
    .replace(/\b(?:import|export)\s+[^;]*?\sfrom\s+["'`][^"'`]+["'`]/g, '');
  for (const [, name] of sqlText.matchAll(tableRegex)) {
    if (!/^(?:set|select|values|where|new|this|the|if)$/i.test(name))
      tables.add(name.split('.').at(-1).toLowerCase());
  }
  return { routes: [...routes], tables: [...tables] };
}

export async function analyze(root, { base, files } = {}) {
  root = await realpath(root);
  const git = async (...args) =>
    (
      await exec('git', ['-c', 'core.fsmonitor=false', '--no-optional-locks', ...args], {
        cwd: root,
        timeout: 12000,
        maxBuffer: 12 * 1024 * 1024,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
      })
    ).stdout;
  let top;
  try {
    top = (await git('rev-parse', '--show-toplevel')).trimEnd();
  } catch {
    throw Error('请指定被测项目的 Git 根目录。无 Git 时可以使用 test --all。');
  }
  if ((await realpath(top)) !== root) throw Error('需要 Git 项目根目录。仅按清单执行可以用 --all。');
  if (base && !/^[a-z0-9][a-z0-9._/~^-]*$/i.test(base)) throw Error('无效的 Git 基准');
  const ls = async (...args) => (await git(...args)).split('\0').filter(safe);
  const revision = async (name) => (await git('rev-parse', '--verify', name + '^{commit}')).trim();
  const [tracked, extra] = await Promise.all([
    ls('ls-files', '-z'),
    ls('ls-files', '--others', '--exclude-standard', '-z'),
  ]);
  let ref = await revision(base ?? 'HEAD').catch(() => null);
  if (!ref && base) throw Error('找不到 Git 基准');
  const diff = (sha) =>
    ls('diff', '--name-only', '--no-renames', '--no-textconv', '--no-ext-diff', '-z', sha, '--');
  let against = base ?? 'HEAD + working tree';
  let changed = files ?? [...(ref ? await diff(ref) : tracked), ...extra];
  if (files) against = 'explicit files';
  if (!changed.length && !files && !base && ref) {
    ref = await revision('HEAD^').catch(() => null);
    changed = ref ? await diff(ref) : tracked;
    against = 'last commit';
  }
  if (!changed.every(safe)) throw Error('只允许项目内的相对文件路径');
  changed = unique(changed);
  const known = new Set([...changed, ...tracked, ...extra].filter(sourceFile));
  const classes = new Map(),
    entries = new Map(),
    inbound = new Map(),
    channels = new Map();
  const issues = [];
  const connect = (map, dep, consumer) => {
    if (!map.has(dep)) map.set(dep, new Set());
    map.get(dep).add(consumer);
  };
  for (const f of known) if (/\.(java|kt)$/.test(f)) connect(classes, path.parse(f).name, f);
  const modified = new Set(changed);
  const old = new Map();
  if (ref) {
    for (const f of changed.filter(sourceFile).slice(0, 120)) {
      const text = await git('show', ref + ':' + f).catch(() => null);
      if (text && text.length <= 500000) old.set(f, text);
    }
    if (changed.filter(sourceFile).length > 120) issues.push('旧版本分析超过 120 个文件，扩大回归范围');
  }
  let bytes = 0;
  for (const f of known) {
    if (entries.size >= 4000 || bytes > 30 * 1024 * 1024) {
      issues.push('扫描已达到容量上限');
      break;
    }
    const abs = join(root, f);
    let current = '';
    try {
      const st = await lstat(abs);
      if (!st.isFile() || (await realpath(abs)) !== abs || st.size > 500000) {
        issues.push('跳过文件 ' + f);
        continue;
      }
      bytes += st.size;
      current = await readFile(abs, 'utf8');
    } catch {
      if (!old.has(f)) {
        issues.push('无法读取 ' + f);
        continue;
      }
    }
    // Parse both revisions so renamed routes and removed consumers retain coverage.
    const sources = [current, ...(old.has(f) ? [old.get(f)] : [])];
    const refs = unique(sources.flatMap((t) => moduleRefs(t, f, known, classes)));
    const facts = sources.map((t) => signals(t, f));
    const info = {
      file: f,
      layer: kind(f),
      imports: refs,
      routes: unique(facts.flatMap((x) => x.routes)),
      tables: unique(facts.flatMap((x) => x.tables)),
    };
    entries.set(f, info);
    for (const dep of refs) connect(inbound, dep, f);
    if (info.layer !== 'test') {
      for (const endpoint of info.routes) connect(channels, 'HTTP ' + endpoint.split(' ')[1], f);
      for (const table of info.tables) connect(channels, 'SQL ' + table, f);
    }
  }
  const affected = new Map(),
    queue = [];
  function push(f, from, reason, forward = false) {
    if (!entries.has(f)) return;
    if (affected.has(f)) {
      if (!forward && affected.get(f).forward) {
        affected.get(f).forward = false;
        queue.push(f);
      }
      return;
    }
    const parent = affected.get(from);
    affected.set(f, {
      ...entries.get(f),
      cause: parent?.cause ?? f,
      via: parent ? [...parent.via, { from, reason }] : [],
      forward,
    });
    queue.push(f);
  }
  for (const f of modified) push(f);
  const crossed = new Set();
  for (const f of queue) {
    const n = affected.get(f);
    if (n.layer === 'test' && !modified.has(f)) continue;
    if (!n.forward) for (const consumer of inbound.get(f) ?? []) push(consumer, f, 'imports');
    // Descend to discover handlers, client wrappers and storage. Don't fan out via every shared helper.
    for (const dep of n.imports) push(dep, f, 'uses', true);
    for (const key of [
      ...n.routes.map((e) => 'HTTP ' + e.split(' ')[1]),
      ...n.tables.map((t) => 'SQL ' + t),
    ]) {
      if (crossed.has(key)) continue;
      crossed.add(key);
      for (const peer of channels.get(key) ?? []) if (peer !== f) push(peer, f, key);
    }
  }
  const list = [...affected.values()].map(({ imports, forward, ...v }) => v);
  const relevant = list.filter((x) => x.layer !== 'test' || modified.has(x.file));
  const unknown = changed.filter((f) => !entries.has(f) && !/\.(md|txt|png|svg|jpg)$/i.test(f));
  if (unknown.length) issues.push('存在未解析的变更文件');
  const shared = changed.some((f) =>
    /(^|\/)(layout|app\.|theme|globals?\.|router\.|auth\.|settings\.|package(-lock)?\.json)/i.test(f),
  );
  return {
    against,
    base: ref,
    changed,
    scanned: entries.size,
    affected: list,
    unknown,
    issues,
    endpoints: unique(relevant.flatMap((x) => x.routes)).sort(),
    tables: unique(relevant.flatMap((x) => x.tables)).sort(),
    broad: shared || issues.length > 0,
  };
}

export function selection(config, impact, { all = false, ids, page } = {}) {
  if (page && !page.startsWith('/')) throw Error('--page 请使用页面路径，如 /orders');
  if (page) {
    const match = (s) => s.type === 'web' && normalizedPath(s.path) === normalizedPath(page);
    const web = config.cases.flatMap((c) => c.steps.filter(match));
    if (!web.length) throw Error('此页面尚未登记回归用例');
    const endpoints = web.flatMap((s) => (s.api ?? []).map((a) => httpKey(a.method, a.path)));
    const reasons = {};
    for (const c of config.cases) {
      const hits = new Set();
      if (c.always) hits.add('固定对照');
      for (const step of c.steps) {
        if (match(step)) hits.add('页面 ' + page.split(/[?#]/)[0]);
        if (step.type === 'http') {
          const key = httpKey(step.method, step.path.replace(/\{\{\w+\}\}/g, ':id'));
          if (endpoints.includes(key)) hits.add(key);
        }
      }
      if (hits.size) reasons[c.id] = [...hits];
    }
    return { ids: Object.keys(reasons), reasons, fallback: false };
  }
  const candidates = new Set([...(impact?.changed ?? []), ...(impact?.affected.map((x) => x.file) ?? [])]);
  const reasons = {};
  for (const c of config.cases) {
    const why = new Set();
    if (ids) {
      if (ids.includes(c.id)) why.add('指定用例');
    } else if (all || impact?.broad) why.add(all ? '全量回归' : '共享改动或分析不完整');
    else {
      if (c.always) why.add('固定对照');
      for (const pattern of c.covers ?? [])
        for (const f of candidates) if (matchesGlob(f, pattern)) why.add(f);
      const route = (method, path) => {
        const key = httpKey(method, path.replace(/\{\{\w+\}\}/g, ':id'));
        if (
          impact?.endpoints.includes(key) ||
          impact?.endpoints.includes(httpKey('*', path.replace(/\{\{\w+\}\}/g, ':id')))
        )
          why.add(key);
      };
      for (const step of c.steps) {
        if (step.type === 'http') route(step.method, step.path);
        if (step.type === 'db' && impact?.tables.includes(step.table.toLowerCase()))
          why.add('SQL ' + step.table);
        if (step.type === 'web') for (const rule of step.api ?? []) route(rule.method, rule.path);
      }
    }
    if (why.size) reasons[c.id] = [...why];
  }
  if (ids?.some((id) => !Object.hasOwn(reasons, id))) throw Error('用例编号不存在');
  let fallback = false;
  if (
    !ids &&
    !all &&
    impact?.changed.length &&
    Object.values(reasons).every((values) => values.every((v) => v === '固定对照'))
  ) {
    fallback = true;
    for (const c of config.cases) reasons[c.id] = ['无可靠映射，扩大到全部已登记用例'];
  }
  return {
    ids: config.cases.filter((c) => Object.hasOwn(reasons, c.id)).map((c) => c.id),
    reasons,
    fallback,
  };
}

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import Ajv from 'ajv';
import { planSchema } from './ui/plan.mjs';

const object = (properties, required = Object.keys(properties)) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
const list = (items, n = 100) => ({ type: 'array', minItems: 1, maxItems: n, items });
const str = (maxLength = 160) => ({
  type: 'string',
  minLength: 1,
  maxLength,
  pattern: '^[^\\x00-\\x1f]+$',
});
const id = { ...str(64), pattern: '^[A-Za-z_][A-Za-z0-9_]*$' };
const envName = { ...str(96), pattern: '^FLOWCHECK_[A-Z0-9_]+$' };
const map = (propertyNames, additionalProperties) => ({
  type: 'object',
  propertyNames,
  additionalProperties,
  minProperties: 1,
  maxProperties: 100,
});
const bool = { type: 'boolean' };
const integer = (minimum = 0, maximum = 120000) => ({ type: 'integer', minimum, maximum });
const scalar = { type: ['number', 'string', 'boolean', 'null'] };
const condition = {
  anyOf: [
    scalar,
    object({ op: { enum: ['eq', 'contains', 'exists', 'gte', 'lte'] }, value: scalar }, ['op']),
  ],
};
const fields = map({ ...str(), pattern: '^[A-Za-z0-9_.-]+$' }, condition);
const path = { ...str(1024), pattern: '^/(?!/)[^\\\\#\\s]*$' };
const status = integer(100, 599);
const argv = list(str(1024), 50);
const http = object(
  {
    type: { const: 'http' },
    method: { enum: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] },
    path,
    query: map(str(100), scalar),
    json: {},
    headersFromEnv: map({ ...str(80), pattern: '^[a-zA-Z0-9-]+$' }, envName),
    expect: object({ status, fields, maxMs: integer(1) }, ['status']),
    save: map(id, str(160)),
    timeoutMs: integer(50),
  },
  ['type', 'method', 'path', 'expect'],
);
const db = object(
  {
    type: { const: 'db' },
    database: id,
    table: id,
    where: map(id, scalar),
    expect: object({ count: integer(0, 1e9), row: map(id, condition) }, ['count']),
    waitMs: integer(0, 30000),
    save: map(id, id),
  },
  ['type', 'database', 'table', 'expect'],
);
const web = object(
  {
    type: { const: 'web' },
    path,
    click: list(str(180), 20),
    ...Object.fromEntries(
      ['action', 'ui', 'api', 'uiOnlyReason', 'waitMs', 'timeoutSec'].map((k) => [
        k,
        planSchema.properties[k],
      ]),
    ),
  },
  ['type', 'path', 'action', 'ui'],
);
const tests = object({ type: { const: 'test' }, argv, timeoutMs: integer(100, 600000) }, ['type', 'argv']);
const caseSchema = object(
  {
    id: { ...str(70), pattern: '^[a-zA-Z][a-zA-Z0-9_-]*$' },
    name: str(120),
    covers: list(str(200)),
    always: bool,
    replayable: bool,
    steps: list({ oneOf: [http, db, web, tests] }, 40),
  },
  ['id', 'name', 'steps'],
);
export const schema = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  title: 'FlowCheck regression plan',
  ...object(
    {
      $schema: str(500),
      baseUrl: str(512),
      service: object({ argv, ready: path, timeoutMs: integer(500, 120000) }, ['argv', 'ready']),
      databases: map(id, {
        oneOf: [
          object({ driver: { const: 'sqlite' }, file: str(500) }),
          object({ driver: { enum: ['postgres', 'mysql'] }, urlEnv: envName, socketEnv: envName }, [
            'driver',
            'urlEnv',
          ]),
        ],
      }),
      cases: list(caseSchema, 500),
    },
    ['cases'],
  ),
};
const validate = new Ajv({ strict: false, allErrors: true }).compile(schema);
export const digest = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
export const mutations = (s) =>
  s.type === 'web' || (s.type === 'http' && !['GET', 'HEAD', 'OPTIONS'].includes(s.method));
export function validateConfig(config) {
  if (!validate(config)) {
    const e = validate.errors.reduce((a, b) => (b.instancePath.length > a.instancePath.length ? b : a));
    throw Error('flowcheck.json ' + e.instancePath + ' ' + e.message);
  }
  const seen = new Set();
  for (const c of config.cases) {
    if (seen.has(c.id)) throw Error('用例 ID 重复 ' + c.id);
    seen.add(c.id);
    const names = new Set(['runId']);
    for (const s of c.steps) {
      if (s.type === 'db') {
        if (!Object.hasOwn(config.databases ?? {}, s.database)) throw Error('数据库未声明 ' + s.database);
        if ((s.expect.row || s.save) && s.expect.count !== 1)
          throw Error('逐字段检查或取值要求 count 等于 1');
      }
      if (s.type === 'http') {
        if (['GET', 'HEAD'].includes(s.method) && Object.hasOwn(s, 'json'))
          throw Error('GET 或 HEAD 不可提交 JSON 正文');
        for (const name of Object.keys(s.headersFromEnv ?? {}))
          if (/^(host|connection|transfer-encoding|content-length|upgrade|proxy-.*)$/i.test(name))
            throw Error('不允许覆盖传输层请求头');
      }
      for (const [field, v] of Object.entries(s.expect?.fields ?? s.expect?.row ?? {})) {
        if (v && typeof v === 'object' && (v.op === 'exists') === Object.hasOwn(v, 'value'))
          throw Error('字段操作和值不匹配 ' + field);
      }
      for (const name of Object.keys(s.save ?? {})) {
        if (names.has(name) || ['constructor', '__proto__', 'prototype'].includes(name))
          throw Error('无效或重复的变量 ' + name);
        names.add(name);
      }
    }
  }
  return config;
}
export async function readConfig(root) {
  let data;
  try {
    data = JSON.parse(await readFile(join(root, 'flowcheck.json'), 'utf8'));
  } catch {
    throw Error('请在项目根目录提供有效的 flowcheck.json，可参考 examples/shop');
  }
  return validateConfig(data);
}
export function origin(config, opts) {
  const raw = opts.url ?? config.baseUrl;
  if (!raw) return undefined;
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw Error('无效的测试服务地址');
  }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.pathname !== '/' || u.search || u.hash)
    throw Error('baseUrl 只允许 HTTP(S) 源，路径在各步骤声明');
  if (!isLocal(u.hostname) && opts.allowOrigin !== u.origin)
    throw Error('外部测试服务必须用 --allow-origin 指定精确源');
  return u.origin;
}
export const isLocal = (host) => ['127.0.0.1', 'localhost', '[::1]'].includes(host);
export function resolveVars(input, ctx, encode = false) {
  if (typeof input === 'string') {
    const read = (name) => {
      if (!Object.hasOwn(ctx, name)) throw Error('缺少上游变量 ' + name);
      return ctx[name];
    };
    const whole = input.match(/^\{\{(\w+)\}\}$/);
    if (whole && !encode) return read(whole[1]);
    return input.replace(/\{\{(\w+)\}\}/g, (_, name) =>
      encode ? encodeURIComponent(String(read(name))) : String(read(name)),
    );
  }
  if (Array.isArray(input)) return input.map((v) => resolveVars(v, ctx));
  if (input && typeof input === 'object')
    return Object.fromEntries(Object.entries(input).map(([k, v]) => [k, resolveVars(v, ctx)]));
  return input;
}
export function urlFor(base, path, ctx = {}) {
  if (!base) throw Error('本步骤需要 baseUrl');
  const url = new URL(resolveVars(path, ctx, true), base);
  if (url.origin !== base || url.username || url.password || url.hash)
    throw Error('禁止跨源拼接或携带凭据');
  return url;
}

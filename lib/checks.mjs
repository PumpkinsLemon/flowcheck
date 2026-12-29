import { readField, summary } from './ui/plan.mjs';
import { resolveVars, urlFor } from './config.mjs';
import { isDeepStrictEqual } from 'node:util';

export class Blocked extends Error {}
export function check(label, actual, expected, op = 'eq') {
  let ok;
  switch (op) {
    case 'eq':
      ok = isDeepStrictEqual(actual, expected);
      break;
    case 'exists':
      ok = actual !== undefined;
      break;
    case 'contains':
      ok =
        (Array.isArray(actual) || (typeof actual === 'string' && typeof expected === 'string')) &&
        actual.includes(expected);
      break;
    case 'gte':
    case 'lte':
      ok =
        typeof actual === 'number' &&
        typeof expected === 'number' &&
        (op === 'gte' ? actual >= expected : actual <= expected);
      break;
    default:
      throw new Blocked('未知检查条件');
  }
  return { label, op, ok, actual: summary(actual), expected: op === 'exists' ? '存在' : summary(expected) };
}
export function fields(obj, rules, ctx) {
  return Object.entries(rules ?? {}).map(([key, rule]) => {
    const { op, value } = rule && typeof rule === 'object' ? rule : { op: 'eq', value: rule };
    return check(key, readField(obj, key), resolveVars(value, ctx), op);
  });
}
export function capture(data, save, ctx) {
  const checks = [];
  for (const [name, key] of Object.entries(save ?? {})) {
    const value = readField(data, key);
    const ok = ['string', 'number', 'boolean'].includes(typeof value) && String(value).length <= 2048;
    if (ok) ctx[name] = value;
    checks.push({
      label: 'save ' + name,
      ok,
      expected: '单个字段',
      actual: ok ? '已提取' : '缺失或非标量',
    });
  }
  return checks;
}
async function jsonBody(response) {
  const chunks = [];
  let size = 0;
  if (!response.body) return undefined;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 1048576) throw new Blocked('响应体超过 1 MiB，未作 JSON 断言');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return undefined;
  }
}
export async function httpStep(s, context) {
  const { base, vars, options, env } = context;
  const url = urlFor(base, s.path, vars);
  for (const [k, v] of Object.entries(resolveVars(s.query, vars) ?? {})) url.searchParams.set(k, String(v));
  const headers = new Headers({ accept: 'application/json' });
  let body;
  if (Object.hasOwn(s, 'json')) {
    body = JSON.stringify(resolveVars(s.json, vars));
    headers.set('content-type', 'application/json');
  }
  for (const [header, name] of Object.entries(s.headersFromEnv ?? {})) {
    if (!env[name]) throw new Blocked('缺少请求头环境变量 ' + name);
    if (url.protocol !== 'https:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
      throw new Blocked('远程带凭据请求需要 HTTPS');
    try {
      headers.set(header, env[name]);
    } catch {
      throw new Blocked('无效的请求头');
    }
  }
  const start = Date.now(),
    timeout = AbortSignal.timeout(s.timeoutMs ?? 8000);
  let response, data;
  try {
    response = await fetch(url, {
      method: s.method,
      headers,
      body,
      redirect: 'manual',
      signal: AbortSignal.any([timeout, options.signal].filter(Boolean)),
    });
    if (s.expect.fields || s.save) data = await jsonBody(response);
    else await response.body?.cancel();
  } catch (e) {
    if (e instanceof Blocked) throw e;
    throw new Blocked(timeout.aborted ? '请求超时，未重发' : '请求未确认，请检查测试服务和网络');
  }
  const ms = Date.now() - start;
  const checks = [check('HTTP', response.status, s.expect.status)];
  if (s.expect.maxMs) checks.push(check('ms', ms, s.expect.maxMs, 'lte'));
  checks.push(...fields(data, s.expect.fields, vars), ...capture(data, s.save, vars));
  return { checks, ms };
}

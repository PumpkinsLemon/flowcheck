import { createHash } from 'node:crypto';

export const obj = (properties, required = Object.keys(properties)) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
export const str = (maxLength, description) => ({ type: 'string', minLength: 1, maxLength, description });
const list = (items, maxItems) => ({ type: 'array', items, minItems: 1, maxItems });
const choice = (...values) => ({ type: 'string', enum: values });
export const int = (minimum, maximum) => ({ type: 'integer', minimum, maximum });
const fields = list(
  obj(
    {
      source: choice('query', 'request', 'response'),
      key: str(100, 'JSON 点路径，如 data.items.0.qty。query 使用原参数名。'),
      op: choice('equals', 'contains', 'exists'),
      value: { type: ['number', 'boolean', 'string', 'null'], maxLength: 200 },
    },
    ['source', 'key', 'op'],
  ),
  32,
);

export const planSchema = obj(
  {
    title: str(120, '简短业务场景，不含用户数据'),
    url: str(1024, '测试页 HTTP(S) 地址，禁止内嵌凭据和敏感参数'),
    action: str(420, '发给 Skydive 的单个业务操作，不含敏感数据、系统命令或站外操作'),
    ui: list(
      obj(
        {
          selector: str(200, '当前页主文档 CSS 选择器，匹配一个元素'),
          check: choice('visible', 'absent', 'text', 'contains', 'value', 'checked'),
          expected: { type: ['string', 'boolean'], maxLength: 200 },
        },
        ['selector', 'check'],
      ),
      16,
    ),
    api: list(
      obj(
        {
          method: choice('GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'),
          path: str(250, '精确路径，如 /api/items/:id，动态段匹配单段，不填查询参数'),
          origin: str(200, '可选，跨域接口必须指定精确源，如 https://test.example.org'),
          phase: choice('load', 'action'),
          status: int(100, 599),
          count: int(0, 100),
          maxMs: int(1, 120000),
          fields,
        },
        ['method', 'path', 'status'],
      ),
      20,
    ),
    uiOnlyReason: str(100, '仅限完全不调用接口的交互，说明原因'),
    waitMs: int(400, 15000),
    timeoutSec: int(15, 300),
    allowRemote: { type: 'boolean', description: '仅在已获授权的非本机测试站点上设 true' },
  },
  ['title', 'url', 'action', 'ui'],
);

export function validate(value, schema, name = '输入') {
  const type = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  const kinds = [schema.type].flat();
  if (!kinds.includes(type) && !(kinds.includes('integer') && Number.isInteger(value))) {
    throw Error(name + ' 类型不正确');
  }
  if (schema.enum && !schema.enum.includes(value)) throw Error(name + ' 选项无效');
  if (type === 'object') {
    if (schema.required.some((k) => !Object.hasOwn(value, k)))
      throw Error(
        name + ' 缺少必需字段 ' + schema.required.filter((k) => !Object.hasOwn(value, k)).join(', '),
      );
    for (const k of Object.keys(value)) {
      if (!Object.hasOwn(schema.properties, k)) throw Error(name + ' 包含未知字段');
      validate(value[k], schema.properties[k], name + '.' + k);
    }
  } else if (type === 'array') {
    if (value.length < schema.minItems || value.length > schema.maxItems)
      throw Error(name + ' 数量超限或为空');
    value.forEach((v, i) => validate(v, schema.items, name + '[' + i + ']'));
  } else if (type === 'string') {
    if (value.length > schema.maxLength || (schema.minLength && !value.trim()) || /[\x00-\x1f]/.test(value))
      throw Error(name + ' 长度或字符无效');
  } else if (
    type === 'number' &&
    (!Number.isFinite(value) || value < schema.minimum || value > schema.maximum)
  ) {
    throw Error(name + ' 超出范围');
  }
}

const sensitive =
  /password|passwd|secret|authorization|cookie|[._-]?token|api[_-]?key|session|credential|bearer\s|密码|口令|验证码/i;
export function endpoint(raw, remote) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw Error('无效的测试 URL');
  }
  if (
    !['http:', 'https:'].includes(u.protocol) ||
    u.username ||
    u.password ||
    sensitive.test(decodeURIComponent(raw))
  ) {
    throw Error('仅接受无凭据的 HTTP(S) 测试地址');
  }
  if (!remote && !['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))
    throw Error('非本机测试站点须明确授权并设置 allowRemote');
  return u;
}

export function prepare(input) {
  validate(input, planSchema, 'plan');
  const plan = structuredClone(input);
  const page = endpoint(plan.url, plan.allowRemote);
  if (!!plan.uiOnlyReason === !!plan.api) throw Error('需要接口检查。纯本地交互可仅提供 uiOnlyReason');
  plan.api ??= [];
  if (sensitive.test(plan.title + ' ' + plan.action) || /[\u2028\u2029]/.test(plan.action))
    throw Error('任务中不能包含敏感信息或认证操作');
  for (const u of plan.ui) {
    const need = !['visible', 'absent'].includes(u.check);
    if (
      need !== Object.hasOwn(u, 'expected') ||
      (need && typeof u.expected !== (u.check === 'checked' ? 'boolean' : 'string'))
    )
      throw Error('UI 预期值与检查类型不匹配');
    if (sensitive.test(u.selector)) throw Error('禁止读取敏感字段');
  }
  for (const rule of plan.api) {
    rule.origin ??= page.origin;
    if (endpoint(rule.origin, plan.allowRemote).origin !== rule.origin)
      throw Error('origin 仅填写协议、主机和端口，不含路径或结尾斜杠');
    if (!/^\/(?!\/)[^?#\s\\]*$/.test(rule.path) || sensitive.test(rule.path))
      throw Error('接口路径应以 / 开头且不含敏感值、查询或片段');
    rule.phase ??= 'action';
    if (rule.count === 0 && (rule.fields || rule.maxMs)) throw Error('禁止请求时不能同时指定响应检查');
    for (const f of rule.fields ?? []) {
      if (
        sensitive.test(f.key) ||
        f.key.split('.').some((k) => ['', '__proto__', 'prototype', 'constructor'].includes(k))
      )
        throw Error('请使用非敏感业务字段');
      if (
        (f.op !== 'exists') !== Object.hasOwn(f, 'value') ||
        (f.op === 'contains' && typeof f.value !== 'string')
      )
        throw Error('字段预期值与 op 不匹配');
    }
  }
  plan.waitMs ??= 4000;
  plan.timeoutSec ??= 100;
  return plan;
}
export const fingerprint = (plan) =>
  createHash('sha256').update(JSON.stringify(plan)).digest('hex').slice(0, 16);
export function matches(rule, url, method, phase) {
  if (method !== rule.method || phase !== rule.phase || rule.origin !== url.origin) return false;
  const path = url.pathname.split('/');
  const pattern = rule.path.split('/');
  return (
    path.length === pattern.length &&
    pattern.every((p, i) => (/^:[a-z]\w*$/i.test(p) ? !!path[i] : p === path[i]))
  );
}
export function readField(obj, key) {
  for (const part of key.split('.')) {
    if (obj == null || typeof obj !== 'object' || !Object.hasOwn(obj, part)) return undefined;
    obj = obj[part];
  }
  return obj;
}
export function testValue(field, value) {
  if (field.op === 'exists') return value !== undefined;
  if (field.op === 'contains') return typeof value === 'string' && value.includes(field.value);
  return value === field.value;
}
export function summary(value) {
  if (value === undefined) return '缺失';
  if (typeof value === 'string') return '文本（' + value.length + ' 字符）';
  if (typeof value === 'number' && Math.abs(value) >= 1e8) return '长数字已隐藏';
  if (value !== null && typeof value === 'object') return Array.isArray(value) ? '数组' : '对象';
  return String(value);
}

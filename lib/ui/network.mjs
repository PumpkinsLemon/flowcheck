import { matches, readField, testValue, summary } from './plan.mjs';

function json(text) {
  if (!text || text.length > 1_048_576) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
function checkField(rule, value) {
  const ok = testValue(rule, value);
  const expected = rule.op === 'exists' ? '存在' : summary(rule.value);
  return { key: rule.source + '.' + rule.key, ok, expected, actual: summary(value) };
}

// Evaluate the selected fields in memory. Never return CDP payloads, headers, or full URLs.
export function trackTraffic(browser, plan) {
  const groups = plan.api.map(() => []);
  const active = new Map();
  let phase = 'load',
    modified = Date.now(),
    overflow = false;
  function beginAction() {
    phase = 'action';
  }
  function fail(requestId, detail) {
    const items = active.get(requestId);
    if (!items) return;
    for (const { record } of items) Object.assign(record, { error: detail, done: true });
    active.delete(requestId);
    modified = Date.now();
  }
  browser.events.on('Network.requestWillBeSent', ({ requestId, request, timestamp, redirectResponse }) => {
    if (redirectResponse) fail(requestId, '发生重定向，未核实目标响应');
    let u;
    try {
      u = new URL(request.url);
    } catch {
      return;
    }
    const items = [];
    plan.api.forEach((rule, i) => {
      if (!matches(rule, u, request.method, phase)) return;
      if (groups[i].length >= 100) {
        overflow = true;
        return;
      }
      const record = { status: null, fields: [], done: false };
      const body = json(request.postData);
      for (const f of rule.fields ?? []) {
        if (f.source === 'query') record.fields.push(checkField(f, u.searchParams.get(f.key) ?? undefined));
        if (f.source === 'request') record.fields.push(checkField(f, readField(body, f.key)));
      }
      groups[i].push(record);
      items.push({ rule, record, start: timestamp });
    });
    if (items.length) {
      active.set(requestId, items);
      modified = Date.now();
    }
  });
  browser.events.on('Network.responseReceived', ({ requestId, response }) => {
    for (const { record } of active.get(requestId) ?? []) {
      record.status = response.status;
      if (response.fromServiceWorker || response.fromDiskCache || response.fromPrefetchCache)
        record.error = '命中缓存或 Service Worker，未证实真实后端请求';
    }
  });
  browser.events.on('Network.loadingFailed', ({ requestId, canceled }) =>
    fail(requestId, canceled ? '请求被取消' : '网络请求失败'),
  );
  browser.events.on('Network.loadingFinished', async ({ requestId, timestamp, encodedDataLength }) => {
    const items = active.get(requestId);
    if (!items) return;
    let parsed,
      unavailable = false;
    if (items.some(({ rule }) => rule.fields?.some((f) => f.source === 'response'))) {
      try {
        if (encodedDataLength > 1_048_576) throw Error();
        const r = await browser.send('Network.getResponseBody', { requestId });
        const text = r.base64Encoded ? Buffer.from(r.body, 'base64').toString('utf8') : r.body;
        if (text.length > 1_048_576) throw Error();
        parsed = json(text);
      } catch {
        unavailable = true;
      }
    }
    if (active.get(requestId) !== items) return;
    for (const { rule, record, start } of items) {
      record.ms = Math.max(0, Math.round((timestamp - start) * 1000));
      for (const f of rule.fields ?? []) {
        if (f.source !== 'response') continue;
        if (unavailable) record.unavailable = true;
        else record.fields.push(checkField(f, readField(parsed, f.key)));
      }
      record.done = true;
    }
    active.delete(requestId);
    modified = Date.now();
  });
  function results() {
    if (overflow) throw Error('单条规则请求超过 100 次，已停止');
    return plan.api.map((rule, i) => {
      const calls = structuredClone(groups[i]);
      const problems = [];
      if (rule.count === undefined ? !calls.length : calls.length !== rule.count) {
        problems.push('预期 ' + (rule.count ?? '至少 1') + ' 次，实际 ' + calls.length + ' 次');
      }
      let incomplete = false;
      for (const [index, call] of calls.entries()) {
        const issues = [];
        if (!call.done || call.unavailable) {
          incomplete = true;
          issues.push(call.unavailable ? '响应体不可用或超过 1 MiB' : '请求尚未结束');
        }
        if (call.error) issues.push(call.error);
        if (call.status !== rule.status)
          issues.push('HTTP 预期 ' + rule.status + '，实际 ' + (call.status ?? '无响应'));
        if (rule.maxMs && call.ms > rule.maxMs) issues.push('耗时超过 ' + rule.maxMs + ' ms');
        for (const f of call.fields)
          if (!f.ok) issues.push(f.key + ' 预期 ' + f.expected + '，实际 ' + f.actual);
        if (issues.length) problems.push('#' + (index + 1) + ' ' + issues.join('，'));
      }
      return {
        label: rule.method + ' ' + rule.path,
        origin: rule.origin,
        phase: rule.phase,
        expectedStatus: rule.status,
        ok: problems.length === 0,
        incomplete,
        count: calls.length,
        calls: calls.slice(0, 10),
        detail: problems.length ? problems.slice(0, 4).join(' / ') : calls.length + ' 次，全部符合预期',
      };
    });
  }
  return {
    beginAction,
    results,
    get quiet() {
      return !active.size && Date.now() - modified >= 450;
    },
  };
}

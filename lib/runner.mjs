import { randomUUID } from 'node:crypto';
import { readConfig, digest, origin, mutations } from './config.mjs';
import { analyze, selection, httpKey } from './impact.mjs';
import { Blocked, httpStep } from './checks.mjs';
import { dbStep } from './database.mjs';
import { testStep, startService, codexRepair } from './process.mjs';
import { webStep } from './web.mjs';
import { prompt, storeReport, loadReport } from './report.mjs';

const entry = { http: httpStep, db: dbStep, test: testStep, web: webStep };
const statusCode = { PASS: 0, FAIL: 1, INCOMPLETE: 2 };
const id = () => Date.now().toString(36) + '-' + randomUUID().slice(0, 8);

function label(s) {
  if (s.type === 'http') return s.method + ' ' + s.path.split('?')[0];
  if (s.type === 'db') return s.database + '.' + s.table;
  if (s.type === 'web') return s.path.split('?')[0];
  return '项目测试';
}
function fingerprint(config, selected, base, options) {
  const web = config.cases.some(
    (c) => selected.ids.includes(c.id) && c.steps.some((s) => s.type === 'web'),
  );
  return digest({ config, ids: selected.ids, base, ui: web ? options.ui : undefined });
}

export async function planFor(root, options) {
  const config = await readConfig(root);
  const base = origin(config, options);
  const impact = options.all || options.ids || options.page ? null : await analyze(root, options);
  const selected = selection(config, impact, options);
  const warnings = [...(impact?.issues ?? [])];
  if (selected.fallback) warnings.push('没有可靠的用例映射，已选中全部登记用例。');
  if (!selected.ids.length) warnings.push('未选中用例，不能判断为通过。');
  const known = config.cases.filter((c) => selected.ids.includes(c.id)).flatMap((c) => c.steps);
  const unchecked =
    impact?.tables.filter((t) => !known.some((s) => s.type === 'db' && t === s.table.toLowerCase())) ?? [];
  if (unchecked.length) warnings.push('缺少数据库断言 ' + unchecked.join('、'));
  const declared = known
    .flatMap((s) => (s.type === 'http' ? [s] : s.type === 'web' ? (s.api ?? []) : []))
    .map((s) => httpKey(s.method, s.path.replace(/\{\{\w+\}\}/g, ':id')));
  for (const endpoint of impact?.endpoints ?? []) {
    const [verb, path] = endpoint.split(' ');
    if (!declared.some((v) => v === endpoint || (verb === '*' && v.endsWith(' ' + path))))
      warnings.push('缺少接口断言 ' + endpoint);
  }
  if (impact?.affected.some((f) => f.layer === 'frontend') && !known.some((s) => s.type === 'web'))
    warnings.push('检测到前端影响，尚无页面用例。');
  return {
    impact,
    selection: selected,
    planId: fingerprint(config, selected, base, options),
    warnings,
    title: options.ids
      ? '指定用例'
      : options.page
        ? '整页回归'
        : options.all
          ? '全部登记用例'
          : '按改动回归',
    rounds: [],
  };
}
function ensureReplayable(cases) {
  const risky = cases.filter((c) => !c.replayable && c.steps.some(mutations));
  if (risky.length)
    throw Error('包含未声明为可重复执行的写入或页面操作 ' + risky.map((c) => c.id).join(', '));
}
function whyBlocked(step, options) {
  if (step.type === 'http' && mutations(step) && !options.writes)
    return '写请求需要 --writes，请使用可复位的测试数据';
  if (step.type === 'web' && !options.ui) return '未选择页面驱动';
  if (
    step.type === 'web' &&
    step.api?.some((x) => mutations({ ...x, type: 'http' }) && x.count !== 0) &&
    !options.writes
  )
    return '测试页会发出写请求，需要 --writes';
  if (step.type === 'test' && !options.projectTests) return '未启用 --project-tests';
}
async function oneCase(c, ctx, round, halt) {
  const { options, config } = ctx;
  const record = { id: c.id, name: c.name, status: 'NOT_RUN', steps: [] };
  const vars = Object.assign(Object.create(null), { runId: randomUUID() });
  let stopped = halt,
    failed = false;
  for (const s of c.steps) {
    const step = { type: s.type, label: label(s), status: 'NOT_RUN', checks: [] };
    record.steps.push(step);
    if (stopped || options.signal?.aborted || (failed && mutations(s))) {
      step.reason = stopped || '前序操作未通过，未执行新的写入';
      continue;
    }
    const reason = whyBlocked(s, options);
    const start = Date.now();
    try {
      if (reason) throw new Blocked(reason);
      const value = await entry[s.type](s, { ...ctx, caseName: c.name, vars, config });
      Object.assign(step, value);
      if (value.blocked) throw new Blocked(value.blocked);
      if (!value.checks.length) throw new Blocked('缺少有效断言');
      step.status = value.checks.every((x) => x.ok) ? 'PASS' : 'FAIL';
      if (step.status === 'FAIL') failed = true;
    } catch (e) {
      step.status = 'BLOCKED';
      step.reason =
        e instanceof Blocked || /缺少上游变量|需要 baseUrl|禁止跨源|无效的测试/.test(e.message)
          ? e.message
          : '执行条件或配置异常，无法验证';
      stopped = '上游步骤受阻';
      if (s.type === 'web' && options.ui === 'skydive' && !reason)
        round.stop = '桌面动作未确认，取消后续派发';
    }
    step.elapsedMs = Date.now() - start;
  }
  const has = (status) => record.steps.some((x) => x.status === status);
  record.status = has('FAIL') ? 'FAIL' : has('BLOCKED') ? 'BLOCKED' : has('NOT_RUN') ? 'NOT_RUN' : 'PASS';
  return record;
}

export async function runRound(root, data, options, labelText = '首次执行') {
  const config = await readConfig(root);
  const base = origin(config, options);
  if (fingerprint(config, data.selection, base, options) !== data.planId)
    throw Error('测试清单、目标地址或页面驱动已变化，拒绝沿用旧轮次。请新建计划。');
  const cases = config.cases.filter((c) => data.selection.ids.includes(c.id));
  if (data.rounds.length) ensureReplayable(cases);
  const context = { config, base, root, options, env: process.env };
  const round = {
    label: labelText,
    at: new Date().toISOString(),
    cases: [],
    counts: { PASS: 0, FAIL: 0, BLOCKED: 0, NOT_RUN: 0 },
  };
  let service;
  try {
    if (cases.length && options.start) service = await startService(context);
    for (const c of cases) {
      if (service?.finished) round.stop = '本轮测试服务已退出';
      const result = await oneCase(c, context, round, round.stop);
      round.cases.push(result);
      round.counts[result.status]++;
    }
  } catch (e) {
    if (!(e instanceof Blocked)) throw e;
    const reason = e.message;
    data.warnings.push(reason);
    for (const c of cases.slice(round.cases.length)) {
      round.cases.push({
        id: c.id,
        name: c.name,
        status: 'BLOCKED',
        steps: c.steps.map((s) => ({
          type: s.type,
          label: label(s),
          status: 'BLOCKED',
          reason,
          checks: [],
        })),
      });
      round.counts.BLOCKED++;
    }
  } finally {
    await service?.close();
  }
  round.status = round.counts.FAIL
    ? 'FAIL'
    : !cases.length || round.counts.BLOCKED || round.counts.NOT_RUN
      ? 'INCOMPLETE'
      : 'PASS';
  const result = { ...data, id: id(), rounds: [...data.rounds, round] };
  const dir = await storeReport(root, result);
  return { data: result, dir, exit: statusCode[round.status] };
}

export async function regression(root, options = {}, repair = codexRepair) {
  if (
    options.run &&
    (options.ids || options.page || options.files || options.all || options.base || options.fix)
  )
    throw Error('原计划复测不能更改范围或再次请求自动修复');
  if (options.run) {
    const previous = await loadReport(root, options.run);
    if (previous.rounds.length >= 3) throw Error('已复测两轮，请重新定位后制定计划');
    return runRound(root, previous, options, '原计划复测');
  }
  const plan = await planFor(root, options);
  const first = await runRound(root, plan, options);
  if (!options.fix || first.exit !== 1) return first;
  const round = first.data.rounds[0];
  if (round.cases.some((c) => c.steps.some((s) => ['BLOCKED', 'NOT_RUN'].includes(s.status)))) {
    return { ...first, note: '存在未确认步骤，保留失败现场，未自动修复。' };
  }
  try {
    const config = await readConfig(root);
    ensureReplayable(config.cases.filter((c) => plan.selection.ids.includes(c.id)));
    if (fingerprint(config, plan.selection, origin(config, options), options) !== plan.planId)
      throw Error('首轮后测试条件发生变化');
    await repair({ root, prompt: prompt(first.data), signal: options.signal });
    return await runRound(root, first.data, options, '修复后复测');
  } catch (e) {
    return {
      ...first,
      note:
        e instanceof Blocked || /未声明|测试清单|首轮后/.test(e.message)
          ? e.message
          : '自动修复未完成，保留首轮结果。',
    };
  }
}

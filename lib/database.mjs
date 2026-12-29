import { realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { isLocal, resolveVars } from './config.mjs';
import { check, fields, capture, Blocked } from './checks.mjs';

function quote(name, driver) {
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name)) throw new Blocked('无效的表名或列名');
  const delimiter = driver === 'mysql' ? '`' : '"';
  return delimiter + name + delimiter;
}
// Only projection, equality / IS NULL and COUNT. No free-form SQL or interpolation of values.
export function statement(driver, step, vars) {
  const params = [];
  const conditions = Object.entries(resolveVars(step.where, vars) ?? {}).map(([key, value]) => {
    const column = quote(key, driver);
    if (value === null) return column + ' IS NULL';
    params.push(driver === 'sqlite' && typeof value === 'boolean' ? Number(value) : value);
    return column + ' = ' + (driver === 'postgres' ? '$' + params.length : '?');
  });
  const columns = [...new Set([...Object.keys(step.expect.row ?? {}), ...Object.values(step.save ?? {})])];
  const selection = columns.length ? columns.map((c) => quote(c, driver)).join(', ') : 'COUNT(*) AS n';
  const sql =
    'SELECT ' +
    selection +
    ' FROM ' +
    quote(step.table, driver) +
    (conditions.length ? ' WHERE ' + conditions.join(' AND ') : '') +
    (columns.length ? ' LIMIT 2' : '');
  return { sql, params, single: !!columns.length };
}
async function sqlite(config, root) {
  const { DatabaseSync } = await import('node:sqlite');
  const file = await realpath(resolve(root, config.file));
  const name = relative(await realpath(root), file);
  if (isAbsolute(name) || name.startsWith('..')) throw new Blocked('SQLite 文件必须位于测试项目内');
  const db = new DatabaseSync(file, {
    readOnly: true,
    allowExtension: false,
    enableDoubleQuotedStringLiterals: false,
  });
  db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=1500');
  return { read: async ({ sql, params }) => db.prepare(sql).all(...params), close: () => db.close() };
}
// Supply a trusted key out of band for MySQL TCP connections without TLS.
// Never request the key over the unauthenticated database connection.
export function mysqlIdentity(env, urlEnv) {
  const key = env[urlEnv + '_SERVER_PUBLIC_KEY'];
  if (key === undefined) return {};
  if (
    !key.trim().startsWith('-----BEGIN PUBLIC KEY-----') ||
    !key.trim().endsWith('-----END PUBLIC KEY-----')
  )
    throw new Blocked('请提供可信的 MySQL 服务端 PEM 公钥');
  return { serverPublicKey: key };
}
function connection(config, { env, options }) {
  const value = env[config.urlEnv];
  if (!value) throw new Blocked('缺少数据库环境变量 ' + config.urlEnv);
  let u;
  try {
    u = new URL(value);
  } catch {
    throw new Blocked('数据库连接字符串无效');
  }
  if (
    !(config.driver === 'mysql' ? ['mysql:'] : ['postgres:', 'postgresql:']).includes(u.protocol) ||
    !u.hostname ||
    !u.username ||
    !/^\/[\w-]+$/.test(u.pathname) ||
    u.search ||
    u.hash
  )
    throw new Blocked('请使用匹配驱动的数据库 URL，含用户名和库名，不带查询参数');
  const local = isLocal(u.hostname);
  if (!local && options.allowDbHost !== u.host)
    throw new Blocked('非本地数据库需指定 --allow-db-host 主机和端口');
  const socket = config.socketEnv ? env[config.socketEnv] : null;
  if (config.socketEnv && (!socket || !isAbsolute(socket) || !local))
    throw new Blocked('需要本机测试数据库的绝对套接字路径');
  return {
    host: u.hostname.replace(/^\[|\]$/g, ''),
    port: Number(u.port) || (config.driver === 'mysql' ? 3306 : 5432),
    database: u.pathname.slice(1),
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    ...(config.driver === 'mysql' ? mysqlIdentity(env, config.urlEnv) : {}),
    ...(!local ? { ssl: { rejectUnauthorized: true } } : {}),
    socket,
  };
}
async function postgres(conf) {
  const { Client } = await import('pg');
  const { socket, ...settings } = conf;
  const client = new Client({
    ...settings,
    host: socket || conf.host,
    connectionTimeoutMillis: 4000,
    statement_timeout: 4000,
    query_timeout: 5000,
  });
  await client.connect();
  return {
    async read({ sql, params }) {
      await client.query('BEGIN READ ONLY');
      try {
        return (await client.query(sql, params)).rows;
      } finally {
        await client.query('ROLLBACK');
      }
    },
    close: () => client.end(),
  };
}
async function mysql(conf) {
  const { createConnection } = await import('mysql2/promise');
  const { socket, ...settings } = conf;
  const client = await createConnection({
    ...settings,
    socketPath: socket || undefined,
    connectTimeout: 4000,
    multipleStatements: false,
  });
  return {
    async read({ sql, params }) {
      await client.query('START TRANSACTION READ ONLY');
      try {
        return (await client.execute({ sql, timeout: 5000 }, params))[0];
      } finally {
        await client.rollback();
      }
    },
    close: () => client.end(),
  };
}
export async function dbStep(step, context) {
  const { config, root, vars, options } = context;
  const db = config.databases[step.database],
    query = statement(db.driver, step, vars);
  let handle;
  try {
    handle =
      db.driver === 'sqlite'
        ? await sqlite(db, root)
        : await (db.driver === 'postgres' ? postgres : mysql)(connection(db, context));
    const until = Date.now() + (step.waitMs ?? 0);
    let checks, rows;
    do {
      options.signal?.throwIfAborted();
      rows = await handle.read(query);
      const count = query.single ? rows.length : Number(rows[0].n);
      checks = [check('count', count, step.expect.count)];
      if (query.single && count === 2) checks[0].actual = '至少 2';
      if (query.single && count === 1) checks.push(...fields(rows[0], step.expect.row, vars));
      if (checks.every((c) => c.ok) || Date.now() >= until) break;
      await sleep(Math.min(150, Math.max(0, until - Date.now())), null, { signal: options.signal });
    } while (true);
    if (query.single && rows.length === 1) checks.push(...capture(rows[0], step.save, vars));
    return { checks };
  } catch (e) {
    if (e instanceof Blocked) throw e;
    throw new Blocked('数据库未完成只读检查，请核对连接、表结构和访问权限');
  } finally {
    await handle?.close();
  }
}

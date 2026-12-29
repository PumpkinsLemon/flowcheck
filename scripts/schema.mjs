import { readFile, writeFile } from 'node:fs/promises';
import { schema } from '../lib/config.mjs';
const dest = new URL('../schemas/flowcheck.schema.json', import.meta.url);
const text = JSON.stringify(schema, null, 2) + '\n';
if (process.argv.includes('--check')) {
  if ((await readFile(dest, 'utf8')) !== text) throw Error('Run npm run schema');
} else await writeFile(dest, text);

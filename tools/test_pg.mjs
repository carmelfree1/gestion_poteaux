// Lance les tests contre un VRAI serveur PostgreSQL (DATABASE_URL_TEST dans .env). Les tests vident cette base : utilisez une base dédiée.
//   npm run test:pg
import '../src/env.js';
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';

const url = process.env.DATABASE_URL_TEST;
if (!url) { console.error('DATABASE_URL_TEST absente du .env. Exemple : postgres://poteaux:MOT_DE_PASSE@localhost:5432/poteaux_test'); process.exit(1); }
const fichiers = readdirSync(new URL('../test/', import.meta.url)).filter((f) => f.endsWith('.test.js')).map((f) => `test/${f}`);
const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--test-concurrency=1', '--test', ...fichiers], { stdio: 'inherit', env: { ...process.env, TEST_PG: '1' } });
process.exit(r.status ?? 1);

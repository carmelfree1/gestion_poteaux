// Charge .env (jamais versionne) dans process.env ; les variables deja definies par le systeme restent prioritaires.
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const f = join(dirname(fileURLToPath(import.meta.url)), '..', '.env');
if (existsSync(f)) process.loadEnvFile(f);

export const env = (k, d) => (process.env[k] !== undefined && process.env[k] !== '' ? process.env[k] : d);

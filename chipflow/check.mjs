#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// check.mjs <job folder>: DRC and LVS of the job's layout file against the netlist of its last build.
import fs from 'node:fs';
import path from 'node:path';
import { checkFiles, line } from '../agent/chat/checks.mjs';

const job = path.resolve(process.argv[2] ?? '.');
const results = await checkFiles(job);
fs.mkdirSync(path.join(job, 'out'), { recursive: true });
fs.writeFileSync(path.join(job, 'out', 'check.json'), `${JSON.stringify(results, null, 1)}\n`);
for (const r of results) console.log(line(r));
process.exit(results.every((r) => r.verdict === 'PASS') ? 0 : 1);

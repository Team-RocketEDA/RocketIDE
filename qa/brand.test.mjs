// SPDX-License-Identifier: GPL-3.0-or-later
// node --test qa/brand.test.mjs
// Nothing a person can see names the upstream app, apart from the few places listed here with why.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(repo, file), 'utf8');

/** The brand as a word: not an identifier such as ZiroLogo or ZIRO_PART. */
export const BRAND = /\b(ZiroEDA|Ziro EDA|ZIRO EDA|Ziro(?![A-Za-z])|ZIRO(?![A-Za-z_]))/;

/** [where, which line, why it stays] */
const ALLOWED = [
  [
    /^common\/dialog_about\//,
    /Based on|ZiroEDA\/ziro-designer|Copyright/,
    'GPL-3.0: the notice of what this is based on',
  ],
  [
    /^designer\/src\/(auth\/(?!AuthGate|GateBackdrop)|cloud\/|github\/)|^designer\/src\/(support\/ChatWidget|ui\/EncryptedIcon)\./,
    /./,
    "ZiroEDA's own online service: our name does not go on their server; no entry reaches it in this app",
  ],
  [
    /^common\/generator\.ts$/,
    /GENERATOR_(VENDOR|APPLICATION) =/,
    'written into saved files; round-trip tests hold it (part 2)',
  ],
  [
    /^designer\/src\/pcm\/defaultRepo\.ts$/,
    /name: 'ZiroEDA', contact|ZiroEDA_[A-Za-z]+'/,
    'who wrote the bundled libraries, and their library names that saved projects refer to',
  ],
];

/** The lines of a source file with the comments blanked out. */
export function code(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, ''))
    .split('\n')
    .map((line) => line.replace(/(^|\s)\/\/.*$/, '$1'));
}

export function sources() {
  return execFileSync('git', ['ls-files'], { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 26 })
    .split('\n')
    .filter(
      (f) =>
        /\.(ts|tsx|js|jsx|mjs|cjs|html|webmanifest)$/.test(f) &&
        !/^(qa|tools|translation|thirdparty|docs|supabase|api|\.github)\/|\.test\./.test(f),
    )
    .filter((f) => fs.existsSync(path.join(repo, f)));
}

/** "file:line: text" for every visible mention that has no reason to stay. */
export function mentions() {
  const found = [];
  for (const file of sources()) {
    code(read(file)).forEach((line, i) => {
      if (!BRAND.test(line)) return;
      if (ALLOWED.some(([where, which]) => where.test(file) && which.test(line))) return;
      found.push(`${file}:${i + 1}: ${line.trim().slice(0, 120)}`);
    });
  }
  return found;
}

test('no visible text names the upstream app', () => {
  assert.deepEqual(mentions(), []);
});

test('About says RocketEDA and what it is based on', () => {
  assert.match(read('common/eda_base_frame_about_titles.ts'), /PRODUCT = 'RocketEDA'/);
  const about = read('common/dialog_about/AboutDialog_main.tsx');
  assert.match(about, /Based on .*ZiroEDA.*\(GPL-3\.0-or-later\)/);
  assert.match(about, /https:\/\/github\.com\/ZiroEDA\/ziro-designer/);
});

test('no support chat: the app ships no outside chat widget', () => {
  const files = [
    ...sources(),
    'common/widgets/shell.css',
    'designer/.env.production',
    'designer/.env.example',
  ];
  const names =
    /ChatWidget|CHAT_WIDGET|chat-widget|setSupportChatOpener|ze-chat-(frame|handle|close)|Crisp/;
  assert.deepEqual(
    files.filter((f) => fs.existsSync(path.join(repo, f)) && names.test(read(f))),
    [],
  );
});

test('no hosted service of the upstream app is asked unless a build names one', () => {
  const live = (file) =>
    file.endsWith('.ts')
      ? code(read(file))
      : read(file)
          .split('\n')
          .filter((line) => !/^\s*#/.test(line));
  const hosts = /\.r2\.dev|ziroeda\.com|ziroeda[a-z-]*\.pages\.dev|ingest[a-z.]*\.sentry\.io/i;
  const files = ['designer/src/libraryHosts.ts', 'designer/.env.production', 'vercel.json'];
  assert.deepEqual(
    files.filter((file) => live(file).some((line) => hosts.test(line))),
    [],
  );
});

// SPDX-License-Identifier: MIT
// One flat model file for KiCad's Simulator from one section of a PDK library:
//   node server/models.mjs <sky130.lib.spice> tt <out.spice>
// The page holds the project's files in memory and follows no chain of 170 includes, so they are pasted in here.
import fs from 'node:fs';
import path from 'node:path';

function paste(file, text, open) {
  return text.replace(/^[ \t]*\.inc(?:l|lude)?[ \t]+"?([^"\s]+)"?.*$/gim, (line, name) => {
    const child = path.resolve(path.dirname(file), name);
    if (open.has(child)) throw new Error(`${child} includes itself`);
    return paste(child, fs.readFileSync(child, 'utf8'), new Set([...open, child]));
  });
}

export function flat(library, section) {
  const found = new RegExp(`^\\.lib[ \\t]+${section}[ \\t]*$([\\s\\S]*?)^\\.endl`, 'm').exec(fs.readFileSync(library, 'utf8'));
  if (!found) throw new Error(`no section ${section} in ${library}`);
  return `* ${path.basename(library)} ${section}, pasted into one file\n${paste(library, found[1], new Set([library]))}\n`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [library, section, out] = process.argv.slice(2);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, flat(path.resolve(library), section));
}

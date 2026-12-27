// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * RocketEDA: a Save writes sheets drawn from Verilog again in the editor's layout. That is not hand
 * work, so the next drawing keeps no copy of them; a real edit is still kept.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readSchematic, serializeSchematic } from '@ziroeda/eeschema';
import { describe, expect, it } from 'vitest';
import { drawDigital } from '../../../eeschema/yosys/server.mjs';
import { parse } from '../../../libs/sexpr/index.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SHEETS = ['digital.kicad_sch', 'sine_rom.kicad_sch'];
const asEditorWrites = (sheet: string): string => serializeSchematic(readSchematic(parse(sheet)));
const yosys = (() => {
  try {
    execFileSync(process.env.YOSYS || 'yosys', ['-V'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!yosys)('saving over sheets drawn from Verilog', () => {
  it('keeps no copy after plain Saves, and one after a real hand edit', async () => {
    const project = path.join(repo, 'build/digital/saves');
    fs.rmSync(project, { recursive: true, force: true });
    fs.cpSync(path.join(repo, 'examples/chip'), project, { recursive: true });
    fs.cpSync(path.join(repo, 'examples/chip/source'), path.join(project, 'source'), {
      recursive: true,
    });
    const read = (name: string): string => fs.readFileSync(path.join(project, name), 'utf8');
    const said: string[] = [];
    const redraw = async (): Promise<void> => {
      fs.appendFileSync(path.join(project, 'source/waveform_gen.v'), '\n// a change\n');
      await drawDigital(project, (note: string) => said.push(note));
    };
    /** Ctrl+S: the editor writes every sheet again in its own layout; `edit` is what a person changed. */
    const save = (edit: (text: string) => string): void => {
      for (const name of SHEETS)
        fs.writeFileSync(path.join(project, name), edit(asEditorWrites(read(name))));
    };
    const copies = (): string[] => fs.readdirSync(project).filter((f) => /\.kept-/.test(f));

    await drawDigital(project, (note: string) => said.push(note));
    for (let round = 0; round < 4; round++) {
      save((text) => text);
      await redraw();
    }
    expect([copies(), said]).toEqual([[], []]);

    save((text) => text.replaceAll('"add"', '"my adder"'));
    expect(read('digital.kicad_sch')).toContain('"my adder"');
    await redraw();
    expect(copies()).toHaveLength(1);
    expect(said).toHaveLength(1);
    expect(read(copies()[0]!)).toContain('"my adder"');
  }, 60_000);
});

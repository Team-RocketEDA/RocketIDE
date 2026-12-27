// Run on a Verilog file: rocket-engine's lint and testbench, one terminal line each. The engine's verdict, as it is.
type Answer = { verdict: string; findings?: { file?: string; line?: number; message: string }[]; log?: string };

const COLOUR: Record<string, string> = { PASS: '\x1b[32m', FAIL: '\x1b[31m', ERROR: '\x1b[33m' };
const CHECKS = [['lint', 'lint'], ['hdl_test', 'testbench']] as const;

export async function verilogChecks(file: string, ask: typeof fetch = fetch): Promise<string[]> {
  const lines = [];
  for (const [op, name] of CHECKS) {
    let answer: Answer;
    try {
      const reply = await ask('/engine/run', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ op, target: file }),
      });
      if (!reply.ok) throw new Error(`the engine endpoint answered ${reply.status}`);
      answer = (await reply.json()) as Answer;
    } catch (error) {
      answer = { verdict: 'ERROR', findings: [], log: (error as Error).message };
    }
    const verdict = answer.verdict === 'PASS' || answer.verdict === 'FAIL' ? answer.verdict : 'ERROR';
    lines.push(`${COLOUR[verdict]}${verdict}\x1b[0m ${name} (rocket-engine)`);
    for (const found of (answer.findings ?? []).slice(0, 20))
      lines.push(`  ${found.file ? `${found.file.split('/').pop()}:${found.line} ` : ''}${found.message}`);
    if (verdict === 'ERROR') lines.push(`  ${String(answer.log ?? '').split('\n')[0]!.slice(0, 300)}`);
  }
  return lines;
}

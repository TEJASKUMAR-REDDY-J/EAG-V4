// Runs the examples with the real Gemini (key from .env) and writes logs/*.md and *.png.
//   node tests/examples.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT, env, sleep, start } from './harness.mjs';

if (!env.GEMINI_API_KEY) { console.log('Put your key in .env first (GEMINI_API_KEY=...).'); process.exit(1); }
mkdirSync(path.join(ROOT, 'logs'), { recursive: true });
const t = await start({ port: 8791, profile: '.test-profile-examples', size: [460, 1000] });
const page = js => t.ev(t.s, js);
async function run(name, q, { say, fresh = true } = {}) {
  if (only && !only.includes(name[0])) return;
  if (fresh) await page(`document.getElementById('new').click()`);
  await page(`(document.getElementById('ask').value = ${JSON.stringify(q)}, document.getElementById('run').click())`); await sleep(300);
  await t.until(async () => {
    if (say !== undefined && await page(`!!document.querySelector('dialog.approval')`)) { await t.shot(t.s, `logs/${name}-question.png`); await page(`document.querySelectorAll('dialog.approval button')[${say ? 1 : 0}].click()`); }
    return page(`document.getElementById('stop').hidden`);
  }, name, 150000);
  await t.until(() => page(`[...document.querySelectorAll('.ui')].every(b => b.querySelector('iframe')?.dataset.ready)`), 'the dashboard', 30000);
  await sleep(3500);
  const md = await t.exportLog();
  writeFileSync(path.join(ROOT, `logs/${name}.md`), md);
  await t.shot(t.s, `logs/${name}.png`);
  console.log(`${name}: ${[...md.matchAll(/\*\*Tool call: `(\w+)`/g)].map(m => m[1]).join(' -> ')}\n   ${(md.split(/Final answer[^\n]*\n/).at(-1) || 'NO ANSWER').trim().slice(0, 300)}`);
}
let code = 0;
const only = process.argv[2]; // e.g. "node tests/examples.mjs 15" runs examples 1 and 5
try {
  await t.setCfg({ key: env.GEMINI_API_KEY, model: env.GEMINI_MODEL || '', serverKey: t.keys.editor, server: t.url });
  await page(`document.getElementById('gear').click()`);
  await t.until(() => page(`/Connected/.test(document.getElementById('setupMsg').textContent)`), 'Gemini key');
  await run('1-all-three-tools', 'Find out why Tesla stock moved in the last month, save the findings in a case file, and show them to me on a dashboard.');
  await run('2-failure', 'Get the last month of prices for Tata Sons (ticker TATASONS.NS) and tell me its biggest move.');
  await run('3-approval-refused', 'Delete the Tesla case.', { say: false });
  await t.setCfg({ serverKey: t.keys.viewer });
  await run('4-read-only-refused', 'Add a note to the Tesla case that says: check again after earnings.');
  await t.setCfg({ serverKey: t.keys.editor });
  await run('5-approval-given', 'Rename the Tesla case to "Tesla after the merger news".', { say: true });
} catch (e) { console.error('FAILED:', e.message); await t.shot(t.s, 'tests/shots/failed.png').catch(() => {}); code = 1; }
await t.close();
process.exit(code);

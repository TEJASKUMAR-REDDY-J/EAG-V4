// Drives the real extension in a throwaway Chrome profile. Tools always hit the real services.
//   node tests/chrome.mjs          scripted stand-in for Gemini (no key needed)
//   node tests/chrome.mjs real     real Gemini, key from .env; writes logs/*.md
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, rmSync, mkdirSync, existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url))), REAL = process.argv[2] === 'real';
const env = Object.fromEntries((existsSync(path.join(ROOT, '.env')) ? readFileSync(path.join(ROOT, '.env'), 'utf8') : '').split(/\r?\n/).filter(l => l.includes('=')).map(l => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '')]));
if (REAL && !env.GEMINI_API_KEY) { console.log('Put your key in .env first (GEMINI_API_KEY=...).'); process.exit(1); }
const sleep = ms => new Promise(r => setTimeout(r, ms));

// stand-in Gemini: price history -> news around the biggest move -> calculate -> table
const call = (name, args) => ({ functionCall: { name, args: { reason: `Testing ${name}.`, ...args } } });
const server = createServer((req, res) => {
  if (req.method === 'GET') return res.end(req.url.startsWith('/models') ? JSON.stringify({ models: [{ name: 'models/gemini-9-flash', supportedGenerationMethods: ['generateContent'] }] }) : '<title>Stock page</title><article>Tesla shares fell today.</article>');
  let raw = ''; req.on('data', d => (raw += d)); req.on('end', () => {
    const { contents } = JSON.parse(raw), q = contents.findLast(c => c.parts[0].text)?.parts[0].text, results = contents.slice(contents.findLastIndex(c => c.role === 'user' && c.parts[0].text) + 1).filter(c => c.role === 'user').map(c => c.parts[0].functionResponse.response);
    const n = results.length; let parts;
    if (/news about Tesla/.test(q)) {
      const m = results[0]?.biggest_moves?.[0];
      parts = [[call('get_price_history', { symbol: 'Tesla Inc', days: 30 })], [call('get_price_history', { symbol: 'TSLA', days: 30 })],
        () => [call('search_news', { query: 'Tesla stock', from_date: results[1].biggest_moves[0].date, to_date: results[1].biggest_moves[0].date }), call('calculate', { expression: '100 * 0.9' })],
        () => { const b = results[1].biggest_moves[0]; const a = contents.at(-1).parts[0].functionResponse.response.articles[0]; return [{ text: `**Likely causes**\n\n| Date | Move | Headline |\n|---|---|---|\n| ${b.date} | ${b.change_pct}% | ${a.title.replace(/\|/g, '/')} <img src=x onerror=alert(1)> |` }]; }][n];
    } else if (/this page/.test(q)) parts = n ? [{ text: `Page says: ${results[0].text}` }] : [call('read_open_page', {})];
    else parts = n ? [{ text: 'Watching.' }] : [call('watch_price', { symbol: 'BTC-USD', direction: 'above', level: 9e9 })];
    if (typeof parts === 'function') parts = parts();
    res.end(JSON.stringify({ candidates: [{ content: { role: 'model', parts } }], usageMetadata: { totalTokenCount: 99 } }));
  });
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const PROFILE = path.join(ROOT, '.test-profile');
const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'].find(existsSync);
rmSync(PROFILE, { recursive: true, force: true });
const chrome = spawn(CHROME, [`--user-data-dir=${PROFILE}`, '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', '--no-first-run', '--headless=new', 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
let seq = 0, buf = ''; const waiting = new Map(), errors = [];
chrome.stdio[4].on('data', c => { buf += c; for (let i; (i = buf.indexOf('\0')) >= 0; buf = buf.slice(i + 1)) { const m = JSON.parse(buf.slice(0, i)); if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description); const p = waiting.get(m.id); if (p) { waiting.delete(m.id); m.error ? p[1](new Error(m.error.message)) : p[0](m.result); } } });
const send = (method, params = {}, sessionId) => new Promise((a, b) => { waiting.set(++seq, [a, b]); chrome.stdio[3].write(JSON.stringify({ id: seq, method, params, sessionId }) + '\0'); });
const ev = async (s, expression) => { const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, s); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description); return r.result.value; };
const until = async (s, js, what, ms = 60000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) if (await ev(s, js)) return; throw new Error(`timed out: ${what}`); };
const attach = async targetId => (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId;
const open = async (url, w, h) => { const { targetId } = await send('Target.createTarget', { url }); const s = await attach(targetId); await send('Runtime.enable', {}, s); if (w) await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false }, s); await sleep(700); return { s, targetId }; };
const shot = async (s, f) => writeFileSync(path.join(ROOT, f), Buffer.from((await send('Page.captureScreenshot', { format: 'png' }, s)).data, 'base64'));

let code = 0;
try {
  await sleep(1000);
  const { id } = await send('Extensions.loadUnpacked', { path: path.join(ROOT, 'extension') });
  const { s } = await open(`chrome-extension://${id}/panel.html`, 420, 900);
  const ask = async (q, ms) => { await ev(s, `(document.getElementById('ask').value = ${JSON.stringify(q)}, document.getElementById('run').click())`); await sleep(300); await until(s, `document.getElementById('stop').hidden`, q, ms); };
  // keep the exported log instead of downloading it
  const exportLog = () => ev(s, `(async () => { let blob; const o = URL.createObjectURL, c = HTMLAnchorElement.prototype.click; URL.createObjectURL = b => o.call(URL, blob = b); HTMLAnchorElement.prototype.click = () => {}; document.getElementById('log').click(); URL.createObjectURL = o; HTMLAnchorElement.prototype.click = c; return blob.text(); })()`);

  if (REAL) {
    mkdirSync(path.join(ROOT, 'logs'), { recursive: true });
    await ev(s, `chrome.storage.local.set({ cfg: { key: ${JSON.stringify(env.GEMINI_API_KEY)}, model: ${JSON.stringify(env.GEMINI_MODEL || '')} } })`);
    await send('Page.reload', {}, s); await sleep(1200);
    await ev(s, `document.getElementById('gear').click()`);
    await until(s, `/Connected|rejected|Gemini/.test(document.getElementById('setupMsg').textContent)`, 'key check');
    console.log(await ev(s, `document.getElementById('setupMsg').textContent`));
    const qs = await ev(s, `[...document.querySelectorAll('#examples button')].map(b => b.textContent)`);
    for (const [i, q] of qs.entries()) {
      await ask(q, 90000);
      const md = await exportLog(), name = `logs/example-${i + 1}`;
      writeFileSync(path.join(ROOT, `${name}.md`), md);
      await shot(s, `${name}.png`);
      console.log(`${name}: ${[...md.matchAll(/\*\*Tool call: `(\w+)`/g)].map(m => m[1]).join(' -> ')} | ${/Final answer/.test(md) ? 'answered' : 'NO ANSWER'}`);
      await ev(s, `document.getElementById('new').click()`);
    }
  } else {
    await ev(s, `chrome.storage.local.set({ cfg: { base: ${JSON.stringify(base)} } })`);
    await send('Page.reload', {}, s); await sleep(1000);
    await ev(s, `(document.getElementById('key').value = 'k', document.getElementById('save').click())`);
    await until(s, `document.getElementById('setupMsg').textContent.includes('Connected')`, 'connect');
    await ev(s, `document.querySelector('#examples button').click()`); await sleep(300);
    await until(s, `document.getElementById('stop').hidden`, 'example 1');
    const names = await ev(s, `[...document.querySelectorAll('.name')].map(n => n.textContent)`);
    assert.deepEqual(names, ['get_price_history', 'get_price_history', 'search_news', 'calculate']);
    assert.equal(await ev(s, `document.querySelectorAll('details.err').length`), 1, 'the bad ticker shows as a tool error, then recovers');
    assert.equal(await ev(s, `document.querySelectorAll('.answer td').length`), 3, 'answer table');
    assert.equal(await ev(s, `document.querySelectorAll('.answer img').length`), 0, 'model text cannot inject HTML');
    await shot(s, 'tests/panel.png');
    const md = await exportLog();
    assert.match(md, /biggest_moves/); assert.match(md, /Final answer \(after 4 iterations\)/);
    // every iteration must log the whole conversation it sent: 1, 3, 5, 7 messages, each starting with the last one's
    const sent = [...md.matchAll(/<summary>Full messages sent[^\n]*\n\n```json\n([\s\S]*?)\n```/g)].map(m => JSON.parse(m[1]));
    assert.deepEqual(sent.map(x => x.length), [1, 3, 5, 7]);
    for (let i = 1; i < sent.length; i++) assert.deepEqual(sent[i].slice(0, sent[i - 1].length), sent[i - 1]);
    console.log('chain, error recovery, table, log: ok');

    await open(`${base}/stock`); // a normal page becomes the open tab
    await ask('What does this page say?');
    assert.match(await ev(s, `[...document.querySelectorAll('.answer')].at(-1).textContent`), /Tesla shares fell today/);
    console.log('reads the open page: ok');

    await ask('Watch Bitcoin');
    await until(s, `document.querySelector('.watch')?.textContent.includes('BTC-USD')`, 'watch listed');
    const { targetInfos } = await send('Target.getTargets');
    const sw = await attach(targetInfos.find(t => t.type === 'service_worker' && t.url.includes(id)).targetId);
    await ev(sw, `checkWatches()`);
    assert.equal(await ev(sw, `chrome.storage.local.get('watches').then(x => x.watches.length)`), 1, 'not crossed: keeps watching');
    await ev(sw, `chrome.storage.local.get('watches').then(x => chrome.storage.local.set({ watches: x.watches.map(w => ({ ...w, level: 1 })) }))`);
    await ev(sw, `checkWatches()`);
    assert.equal(await ev(sw, `chrome.notifications.getAll().then(n => Object.keys(n).length)`), 1, 'notified');
    assert.equal(await ev(sw, `chrome.storage.local.get('watches').then(x => x.watches.length)`), 0, 'one alert, then done');
    console.log('price watch notifies once: ok');
    assert.deepEqual(errors, []);
    console.log('ALL CHROME CHECKS PASSED');
  }
} catch (e) { console.error('FAILED:', e.message); code = 1; }
try { await Promise.race([send('Browser.close'), sleep(2000)]); } catch {}
chrome.kill(); server.close(); await sleep(700);
rmSync(PROFILE, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); // the key only ever lived in this profile
process.exit(code);

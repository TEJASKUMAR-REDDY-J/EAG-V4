// The whole product in a real Chrome with the real MCP server. Gemini is replaced by a script, so no key and no quota are needed.
//   node tests/chrome.mjs
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { ROOT, sleep, start } from './harness.mjs';

mkdirSync(path.join(ROOT, 'tests/shots'), { recursive: true });
const call = (name, args = {}) => ({ functionCall: { name, args: { reason: `Testing ${name}.`, ...args } } });
let lastTools = [];
const gemini = createServer((req, res) => {
  if (req.method === 'GET') return res.end(JSON.stringify({ models: [{ name: 'models/gemini-9-flash', supportedGenerationMethods: ['generateContent'] }] }));
  let raw = ''; req.on('data', d => (raw += d)); req.on('end', () => {
    const { contents, tools } = JSON.parse(raw), at = contents.findLastIndex(c => c.role === 'user' && c.parts[0].text), q = contents[at].parts[0].text;
    lastTools = tools[0].functionDeclarations;
    const r = contents.slice(at + 1).filter(c => c.role === 'user').flatMap(c => c.parts.map(p => p.functionResponse.response)), last = r.at(-1);
    const news = d => call('search_news', { query: 'Tesla stock', from_date: new Date(Date.parse(d) - 86400000).toISOString().slice(0, 10), to_date: d });
    let parts;
    if (/^Find out why Tesla/.test(q)) {
      const m = r[1]?.biggest_moves;
      parts = [() => [call('get_price_history', { symbol: 'Tesla Inc' })], () => [call('get_price_history', { symbol: 'TSLA', days: 30 })], () => [news(m[0].date), news(m[1].date)], null,
        () => [call('create_case', { symbol: 'TSLA', title: 'Why Tesla moved {{ 7*7 }}', summary: 'Two news days <img src=x onerror=alert(1)> likely explain most of it.', events: [0, 1].map(i => ({ date: m[i].date, cause: `Likely cause number ${i + 1}`, confidence: 'medium', news_ids: r[2 + i].articles.slice(0, 2).map(a => a.id) })) })],
        () => [call('show_dashboard', { case_id: last.case_id })]][r.length]?.() || [{ text: 'Saved and shown.' }];
    } else if (/^Delete/.test(q)) parts = r.length === 0 ? [call('list_cases')] : r.length === 1 ? [call('delete_case', { case_id: last.cases[0].case_id })] : [{ text: last.deleted ? 'It is deleted.' : `Not deleted: ${last.error}` }];
    else if (/^Rename/.test(q)) parts = r.length === 0 ? [call('update_case', { case_id: 'why-tesla-moved-7-7', title: 'A calmer title' })] : [{ text: last.saved ? 'Renamed.' : `Not renamed: ${last.error}` }];
    else if (/^Show me all/.test(q)) parts = r.length ? [{ text: 'Here is the board.' }] : [call('show_dashboard')];
    else if (/^Use a tool/.test(q)) parts = r.length ? [{ text: `Said: ${last.error} ${last.hint}` }] : [call('make_coffee')];
    else parts = [{ text: `Tools: ${lastTools.length}` }];
    res.end(JSON.stringify({ candidates: [{ content: { role: 'model', parts } }], usageMetadata: { totalTokenCount: 99 } }));
  });
});
await new Promise(r => gemini.listen(0, '127.0.0.1', r));

const t = await start({ port: 8790 });
const { s, ev, until, frame } = t, page = js => ev(s, js);
const cases = () => readdirSync(t.DATA).filter(f => f.startsWith('case_'));
const askOnly = q => page(`(document.getElementById('ask').value = ${JSON.stringify(q)}, document.getElementById('run').click())`);
const done = () => until(() => page(`document.getElementById('stop').hidden`), 'the run to finish');
const ask = async q => { await askOnly(q); await sleep(200); await done(); return page(`[...document.querySelectorAll('.answer')].at(-1)?.textContent`); };
const dialog = () => until(() => page(`document.querySelector('dialog.approval')?.innerText`), 'the approval question');
const press = n => page(`document.querySelectorAll('dialog.approval button')[${n}].click()`);
const inUi = (js, what, text) => until(async () => (await frame(js, text))?.value, what, 20000);
const button = (label, text) => inUi(`(() => { const b = [...document.querySelectorAll('button,[role=tab]')].find(b => b.innerText.trim() === ${JSON.stringify(label)} && !b.disabled); if (!b) return false; b.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })); b.click(); return true; })()`, `button "${label}"`, text);
const ok = what => console.log(`ok  ${what}`);
let code = 0;
try {
  // keys
  await t.setCfg({ base: `http://127.0.0.1:${gemini.address().port}`, server: t.url });
  await page(`(document.getElementById('key').value = 'k', document.getElementById('save').click(), document.getElementById('serverKey').value = 'wrong key', document.getElementById('saveServer').click())`);
  await until(() => page(`/did not accept/.test(document.getElementById('serverMsg').textContent)`), 'wrong key message');
  await page(`(document.getElementById('serverKey').value = ${JSON.stringify(t.keys.editor)}, document.getElementById('saveServer').click())`);
  await until(() => page(`document.getElementById('setupMsg').textContent.startsWith('Connected')`), 'Gemini connection');
  await until(() => page(`/Connected with 9 tools/.test(document.getElementById('serverMsg').textContent)`), 'server connection');
  ok('a wrong server key is explained, the right one connects');

  // one prompt, all three kinds of tool
  await page(`document.querySelector('#examples button').click()`); await sleep(300); await done();
  const names = await page(`[...document.querySelectorAll('.name')].map(n => n.firstChild.textContent)`);
  assert.deepEqual(names, ['get_price_history', 'get_price_history', 'search_news', 'search_news', 'create_case', 'show_dashboard']);
  assert.equal(await page(`document.querySelectorAll('details.err').length`), 1, 'the bad ticker fails, then the model recovers');
  assert.equal(cases().length, 1);
  assert.ok(lastTools.find(x => x.name === 'create_case').parametersJsonSchema.required.includes('reason'));
  ok('one prompt: internet, file and UI tools, with one error recovered');
  const text = await inUi(`document.body.innerText.includes('Explained moves') && document.body.innerText`, 'the dashboard', 'Why Tesla moved');
  assert.match(text, /\{\{ 7\*7 \}\}/, 'template text in a title is shown, not run'); assert.match(text, /<img src=x/);
  assert.equal(await inUi(`document.querySelectorAll('img').length + 1`, 'images', 'Why Tesla'), 1);
  await sleep(500); await t.shot(s, 'tests/shots/panel.png');
  ok('the Prefab dashboard is drawn, and saved text cannot run as code or template');

  // inside the UI
  const cards = `[...document.querySelectorAll('.pf-app-root *')].filter(e => e.children.length === 0 && /^Likely cause number/.test(e.textContent)).length`;
  assert.equal(await inUi(cards, 'cards', 'Explained moves'), 2);
  await inUi(`document.querySelectorAll('svg.recharts-surface').length >= 2`, 'charts');
  await sleep(400); await t.shot(s, 'tests/shots/charts.png');
  await button('Notes');
  await inUi(`(() => { const i = document.querySelector('input[placeholder="Add a note"]'); if (!i) return false; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, 'Check again {{ 7*7 }}'); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`, 'note field');
  await button('Save note');
  await inUi(`document.body.innerText.includes('Check again {{ 7*7 }}')`, 'the saved note');
  ok('charts and notes work; a note is saved to the file from the UI');
  await button('Explained moves'); await button('Ask the agent to dig deeper');
  await until(() => page(`/^Look deeper into why Tesla/.test(document.getElementById('ask').value)`), 'the question in the ask box');
  assert.equal(await page(`document.getElementById('stop').hidden`), true, 'the UI cannot start the agent by itself');
  ok('"Ask the agent" only fills in the question');
  assert.equal(await inUi(`(async () => { try { await fetch('https://example.com'); return 'open'; } catch { return 'blocked'; } })()`, 'network'), 'blocked');
  assert.equal(await inUi(`typeof chrome !== 'undefined' && chrome.storage ? 'open' : 'blocked'`, 'storage'), 'blocked');
  ok('the UI frame has no network and no access to the keys');

  // approval
  await askOnly('Delete the Tesla case.');
  assert.match(await dialog(), /Permanently delete the case "Why Tesla moved[\s\S]*cannot be undone/);
  await t.shot(s, 'tests/shots/approval.png');
  await press(0); await done();
  assert.match(await page(`[...document.querySelectorAll('.answer')].at(-1).textContent`), /did not approve/); assert.equal(cases().length, 1);
  await askOnly('Delete the Tesla case.'); await dialog();
  await page(`document.getElementById('stop').click()`); await done();
  assert.equal(await page(`document.querySelectorAll('dialog').length`), 0); assert.equal(cases().length, 1);
  ok('refusing, or pressing Stop at the question, changes nothing');
  await askOnly('Rename it.'); assert.match(await dialog(), /New title: A calmer title/); await press(1); await done();
  assert.equal(await page(`[...document.querySelectorAll('.answer')].at(-1).textContent`), 'Renamed.');
  ok('an approved change is saved');

  // board, unknown tool, full tab
  assert.equal(await ask('Show me all my saved cases.'), 'Here is the board.');
  await button('Open case', 'Saved cases'); await inUi(`document.body.innerText.includes('A calmer title') && document.body.innerText.includes('Explained moves')`, 'case opened from the board', 'All cases');
  ok('the board opens a case in place');
  assert.match(await ask('Use a tool that does not exist'), /no tool called.*create_case/);
  const tab = await t.open(`chrome-extension://${t.id}/dashboard.html?case=why-tesla-moved-7-7`, 1200, 800);
  await until(() => ev(tab.s, `document.querySelector('iframe.app')?.dataset.ready`), 'full tab'); await sleep(1200); await t.shot(tab.s, 'tests/shots/tab.png');
  // drag the size filter with a real mouse: the 4.6% day goes, the 10% day stays
  const [x, y] = await inUi(`(() => { const e = document.querySelector('[data-slot=slider-thumb]'); if (!e) return; e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`, 'the size filter');
  const mouse = (type, X) => t.send('Input.dispatchMouseEvent', { type, x: X, y, button: 'left', buttons: 1, clickCount: 1 }, tab.s);
  await mouse('mousePressed', x); for (let i = 1; i <= 10; i++) await mouse('mouseMoved', x + i * 60); await mouse('mouseReleased', x + 600);
  await inUi(`${cards} === 1 && document.body.innerText.includes('Likely cause number 1')`, 'filtered cards');
  const gone = await t.open(`chrome-extension://${t.id}/dashboard.html?case=nope`);
  await until(() => ev(gone.s, `/There is no case "nope"/.test(document.getElementById('msg').textContent)`), 'missing case message');
  await t.send('Target.closeTarget', { targetId: tab.targetId }); await t.send('Target.closeTarget', { targetId: gone.targetId });
  ok('the dashboard opens in its own tab, its size filter works, and a missing case is explained');
  const md = await t.exportLog();
  for (const re of [/The user:\*\* refused/, /The user:\*\* approved/, /clicked in the dashboard:\*\* `add_note`/]) assert.match(md, re);
  assert.ok(!md.includes(t.keys.editor)); ok('the log holds approvals and clicks, and no key');

  // read-only
  await page(`document.getElementById('new').click()`); await t.setCfg({ serverKey: t.keys.viewer });
  assert.match(await ask('Delete the Tesla case.'), /Permission denied/);
  assert.equal(await page(`document.querySelectorAll('dialog').length`), 0); assert.equal(cases().length, 1);
  ok('a read-only key is refused by the server');

  // server gone, then back
  await t.setCfg({ serverKey: t.keys.editor }); await t.stopServer();
  assert.equal(await ask('Hello'), 'Tools: 3'); assert.match(await page(`document.querySelector('.warn').textContent`), /not running/);
  await t.startServer(); assert.equal(await ask('Hello'), 'Tools: 12');
  await askOnly('Delete the Tesla case.'); await dialog(); await press(1); await done(); assert.equal(cases().length, 0);
  ok('without the server the agent says so; after a restart the approved delete works');
  assert.deepEqual(t.errors, []);
  console.log('ALL CHROME CHECKS PASSED');
} catch (e) { console.error('FAILED:', e.stack.slice(0, 1500)); console.error(t.errors, t.serverLog().slice(-800).replace(/(edit|read)_\S+/g, '***')); await t.shot(s, 'tests/shots/failed.png').catch(() => {}); code = 1; }
await t.close(); gemini.close();
process.exit(code);

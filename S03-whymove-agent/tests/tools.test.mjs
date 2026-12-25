// node tests/tools.test.mjs          offline checks
// node tests/tools.test.mjs live     also calls the real price and news services
import assert from 'node:assert/strict';
import { calculate, parseNews, toRows, runTool, crossed, declarations } from '../extension/tools.js';
import { runAgent } from '../extension/agent.js';

// calculate
const fib = [0, 1, 1, 2, 3, 5].reduce((a, n) => a + Math.exp(n), 0);
assert.ok(Math.abs(calculate('sum(exp(0), exp(1), exp(1), exp(2), exp(3), exp(5))') - fib) < 1e-9);
for (const [e, v] of [['2+3*4', 14], ['(2+3)*4', 20], ['-2^2', -4], ['2^3^2', 512], ['2^-1', 0.5], ['10-4-3', 3], ['1.5e3/3', 500], ['round(2.345, 1)', 2.3], ['mean(1,2,6)', 3], ['ln(e)', 1], ['7%4', 3]]) assert.equal(calculate(e), v, e);
for (const [e, re] of [['2+', /ends too early/], ['1,000', /Unexpected ","/], ['$5', /Unexpected character "\$"/], ['fib(6)', /not something I can calculate/], ['1/0', /not a finite/], ['sum(1,2', /Expected "\)"/], ['constructor(1)', /not something/]]) assert.throws(() => calculate(e), re, e);

// tool errors are readable objects with a hint, never exceptions
const bad = async (n, a, re) => { const r = await runTool(n, a); assert.match(r.error, re); assert.ok(r.hint, 'has a hint'); };
await bad('calculate', {}, /Missing argument "expression"/);
await bad('get_price_history', { symbol: 'TSLA', days: 'thirty' }, /"days" must be integer/);
await bad('get_price_history', { symbol: 'TSLA', days: 400 }, /between 2 and 90/);
await bad('search_news', { query: 'x', from_date: '1 Dec', to_date: '2026-12-02' }, /not a valid date/);
await bad('watch_price', { symbol: 'TSLA', direction: 'up', level: 5 }, /must be one of: above, below/);
await bad('make_coffee', {}, /no tool called/);
for (const d of declarations) { assert.ok(d.description.length > 40); for (const p of Object.values(d.parameters.properties)) assert.ok(p.description, d.name); }

// prices: change vs the previous trading day; empty days skipped
const at = d => Math.floor(Date.now() / 1000) - d * 86400;
const rows = toRows({ meta: { gmtoffset: 0 }, timestamp: [at(9), at(3), at(2), at(1)], indicators: { quote: [{ close: [100, 110, null, 99] }] } }, 5);
assert.deepEqual(rows.map(r => r.change_pct), [10, -10]);

// news: decoded, in range, sorted, at most 3 a day
const item = (t, d) => `<item><title>${t} - WSJ</title><pubDate>${d}</pubDate><source url="x">WSJ</source></item>`;
const xml = item('B &amp; C', 'Wed, 02 Dec 2026 10:00:00 GMT') + item('Old', 'Sun, 01 Nov 2026 10:00:00 GMT') + [1, 2, 3, 4].map(n => item(`A${n}`, 'Tue, 01 Dec 2026 09:00:00 GMT')).join('');
assert.deepEqual(parseNews(xml, '2026-12-01', '2026-12-02', 10).map(n => n.title), ['A1', 'A2', 'A3', 'B & C']);
assert.ok(crossed(101, 'above', 100) && !crossed(99, 'above', 100) && crossed(99, 'below', 100));

// the loop: each query carries everything before it; a tool error goes back to the model; model turns are kept verbatim
const script = [
  { parts: [{ functionCall: { name: 'calculate', args: { reason: 'r', expression: 'fib(6)' }, id: 'c1' }, thoughtSignature: 'sig' }] },
  { parts: [{ functionCall: { name: 'calculate', args: { reason: 'r', expression: '6*7' } } }] },
  { parts: [{ text: 'It is 42.' }] },
];
const sent = [];
globalThis.realFetch = fetch;
globalThis.fetch = async (u, o) => { sent.push(JSON.parse(o.body)); return new Response(JSON.stringify({ candidates: [{ content: { role: 'model', ...script[sent.length - 1] } }] })); };
const events = [];
const r = await runAgent({ key: 'k', model: 'm', question: 'q', onEvent: e => events.push(e.type) });
globalThis.fetch = globalThis.realFetch;
assert.equal(r.answer, 'It is 42.');
assert.deepEqual(sent.map(s => s.contents.length), [1, 3, 5], 'history grows with every query');
assert.equal(sent[1].contents[1].parts[0].thoughtSignature, 'sig');
assert.match(sent[1].contents[2].parts[0].functionResponse.response.error, /fib/);
assert.equal(sent[1].contents[2].parts[0].functionResponse.id, 'c1');
assert.equal(sent[2].contents[4].parts[0].functionResponse.response.result, 42);
assert.deepEqual(events, ['question', 'query', 'llm', 'tool', 'query', 'llm', 'tool', 'query', 'llm', 'final']);
// a busy model hands over to the backup mid-run, and foreign thought signatures are replaced
const seen = []; let nth = 0;
globalThis.fetch = async (u, o) => { const m = u.match(/models\/(\w+)/)[1]; seen.push(m); if (m === 'main' && ++nth > 1) return new Response('{"error":{"message":"high demand"}}', { status: 503 });
  return new Response(JSON.stringify({ candidates: [{ content: { role: 'model', ...(m === 'main' ? script[0] : (assert.equal(JSON.parse(o.body).contents[1].parts[0].thoughtSignature, 'skip_thought_signature_validator'), script[2])) } }] })); };
assert.equal((await runAgent({ key: 'k', model: 'main', backups: ['spare'], question: 'q' })).answer, 'It is 42.');
assert.deepEqual(seen, ['main', 'main', 'spare']);
globalThis.fetch = globalThis.realFetch;
// a model that never answers is dropped after `patience` ms, and Stop works while waiting
const { createServer } = await import('node:http');
const mute = createServer((q, s) => (q.url.includes('mute') ? 0 : s.end(JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] } }] }))));
await new Promise(r => mute.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${mute.address().port}`;
assert.equal((await runAgent({ key: 'k', base, model: 'mute', backups: ['spare'], question: 'q', patience: 300 })).answer, 'ok');
const stop = new AbortController(); setTimeout(() => stop.abort(), 200);
await assert.rejects(runAgent({ key: 'k', base, model: 'mute', question: 'q', signal: stop.signal }), { name: 'AbortError' });
mute.closeAllConnections(); mute.close();
console.log('offline checks passed');

if (process.argv[2] === 'live') {
  const p = await runTool('get_price_history', { symbol: 'TSLA', days: 30 });
  assert.ok(p.rows?.length > 12, JSON.stringify(p)); console.log(p.name, p.rows.length, 'days; biggest', JSON.stringify(p.biggest_moves[0]));
  assert.ok(p.rows.every(x => x.change_pct != null));
  const d = p.biggest_moves[0].date;
  const n = await runTool('search_news', { query: 'Tesla stock', from_date: new Date(new Date(d) - 864e5).toISOString().slice(0, 10), to_date: d });
  assert.ok(n.articles?.length, JSON.stringify(n)); console.log(n.articles.slice(0, 4).map(a => `${a.date} ${a.title} (${a.source})`).join('\n'));
  await bad('get_price_history', { symbol: 'NOPEXYZ1', days: 30 }, /No price data/);
  console.log('live checks passed');
}

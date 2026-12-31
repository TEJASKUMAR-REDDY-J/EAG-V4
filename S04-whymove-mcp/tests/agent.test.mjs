// node tests/tools.test.mjs          offline checks
import assert from 'node:assert/strict';
import { calculate, runTool, crossed, declarations } from '../extension/tools.js';
import { runAgent } from '../extension/agent.js';
import { Mcp } from '../extension/mcp.js';
import { makeToolbox } from '../extension/toolbox.js';

// calculate
const fib = [0, 1, 1, 2, 3, 5].reduce((a, n) => a + Math.exp(n), 0);
assert.ok(Math.abs(calculate('sum(exp(0), exp(1), exp(1), exp(2), exp(3), exp(5))') - fib) < 1e-9);
for (const [e, v] of [['2+3*4', 14], ['(2+3)*4', 20], ['-2^2', -4], ['2^3^2', 512], ['2^-1', 0.5], ['10-4-3', 3], ['1.5e3/3', 500], ['round(2.345, 1)', 2.3], ['mean(1,2,6)', 3], ['ln(e)', 1], ['7%4', 3]]) assert.equal(calculate(e), v, e);
for (const [e, re] of [['2+', /ends too early/], ['1,000', /Unexpected ","/], ['$5', /Unexpected character "\$"/], ['fib(6)', /not something I can calculate/], ['1/0', /not a finite/], ['sum(1,2', /Expected "\)"/], ['constructor(1)', /not something/]]) assert.throws(() => calculate(e), re, e);

// tool errors are readable objects with a hint, never exceptions
const bad = async (n, a, re) => { const r = await runTool(n, a); assert.match(r.error, re); assert.ok(r.hint, 'has a hint'); };
await bad('calculate', {}, /Missing argument "expression"/);
await bad('watch_price', { symbol: 'TSLA', direction: 'up', level: 5 }, /must be one of: above, below/);
await bad('make_coffee', {}, /no tool called/);
for (const d of declarations) { assert.ok(d.description.length > 40); for (const p of Object.values(d.parameters.properties)) assert.ok(p.description, d.name); }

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
const r = await runAgent({ toolbox: makeToolbox(null), key: 'k', model: 'm', question: 'q', onEvent: e => events.push(e.type) });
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
assert.equal((await runAgent({ toolbox: makeToolbox(null), key: 'k', model: 'main', backups: ['spare'], question: 'q' })).answer, 'It is 42.');
assert.deepEqual(seen, ['main', 'main', 'spare']);
globalThis.fetch = globalThis.realFetch;
// a model that never answers is dropped after `patience` ms, and Stop works while waiting
const { createServer } = await import('node:http');
const mute = createServer((q, s) => (q.url.includes('mute') ? 0 : s.end(JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] } }] }))));
await new Promise(r => mute.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${mute.address().port}`;
assert.equal((await runAgent({ toolbox: makeToolbox(null), key: 'k', base, model: 'mute', backups: ['spare'], question: 'q', patience: 300 })).answer, 'ok');
const stop = new AbortController(); setTimeout(() => stop.abort(), 200);
await assert.rejects(runAgent({ toolbox: makeToolbox(null), key: 'k', base, model: 'mute', question: 'q', signal: stop.signal }), { name: 'AbortError' });
mute.closeAllConnections(); mute.close();
console.log('offline checks passed');


// the MCP client: every kind of trouble becomes a message with a next step
const mcp = new Mcp({ key: 'k', ask: async () => 'approve' });
const reply = (body, status = 200, type = 'application/json') => async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': type } });
const trouble = async (f, re) => { globalThis.fetch = f; await assert.rejects(mcp.listTools(), e => re.test(e.message) && !!e.hint); };
await trouble(async () => { throw new TypeError('Failed to fetch'); }, /not running/);
await trouble(reply('', 401), /did not accept/);
await trouble(reply('<html>oops</html>', 500, 'text/html'), /without a usable reply/);
await trouble(reply({ error: { code: -1, message: 'no such method' } }), /no such method/);
globalThis.fetch = reply('event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"tools":[{"name":"wipe","description":"d","inputSchema":{"type":"object","properties":{"id":{"type":"string"}},"required":["id"]}},{"name":"calculate","description":"clash"},{"name":"hidden","_meta":{"ui":{"visibility":["app"]}}}]}}\n\n', 200, 'text/event-stream');
await mcp.listTools();
const box = makeToolbox(mcp);
assert.deepEqual(box.declarations.map(d => d.name), ['calculate', 'read_open_page', 'watch_price', 'wipe'], 'no duplicate names, no UI-only tools');
// approval round trip: the ticket and the answer go back, `reason` never reaches the server
const bodies = [];
globalThis.fetch = async (u, o) => { const b = JSON.parse(o.body); bodies.push(b.params); return new Response(JSON.stringify({ result: b.params.requestState ? { structuredContent: { gone: true } } : { resultType: 'input_required', requestState: 'T', inputRequests: { a: { method: 'elicitation/create', params: { message: 'Sure?' } } } } }), { headers: { 'content-type': 'application/json' } }); };
assert.deepEqual((await box.run('wipe', { reason: 'r', id: '1' })).result, { gone: true });
assert.deepEqual(bodies.map(b => b.arguments), [{ id: '1' }, { id: '1' }]);
assert.deepEqual([bodies[1].requestState, bodies[1].inputResponses.a], ['T', { action: 'accept', content: { approve: true } }]);
mcp.ask = async () => 'cancel'; await box.run('wipe', { id: '1' });
assert.equal(bodies.at(-1).inputResponses.a.action, 'cancel');
globalThis.fetch = reply({ result: { isError: true, content: [{ type: 'text', text: 'Broke. What to do next: fix it.' }] } });
assert.deepEqual((await box.run('wipe', { id: '1' })).result, { error: 'Broke.', hint: 'fix it.' });
globalThis.fetch = globalThis.realFetch;
console.log('agent, browser tools and MCP client: ok');
process.exit(0);

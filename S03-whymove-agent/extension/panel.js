import { runAgent, listModels, API } from './agent.js';

const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const store = chrome.storage.local;
const EXAMPLES = [
  'Find news about Tesla for the last month and link each news date to the price movement on that date.',
  'Calculate the sum of the exponential values of the first 6 Fibonacci numbers.',
  'Watch Bitcoin and tell me as soon as it rises 1% from its price now.',
];
let contents = [], log = [], abort = null;
let cfg = { base: API, ...(await store.get('cfg')).cfg };

// ---------- key ----------
const showSetup = on => { $('setup').hidden = !on; $('gear').setAttribute('aria-expanded', on); };
async function connect() {
  const key = $('key').value.trim() || cfg.key;
  if (!key) return ($('setupMsg').textContent = 'Paste a key first.');
  $('setupMsg').textContent = 'Checking…';
  try {
    const models = await listModels(key, cfg.base);
    if (!models.length) throw new Error('This key has no Gemini Flash models.');
    const model = models.includes(cfg.model) ? cfg.model : models.find(m => /lite/.test(m)) || models[0]; // Lite is fast, and has the most free quota
    $('model').replaceChildren(...models.map(m => new Option(m, m, false, m === model)));
    $('model').hidden = false;
    cfg = { ...cfg, key, model, models };
    await store.set({ cfg });
    $('key').value = '';
    $('setupMsg').textContent = `Connected. Using ${model}.`;
  } catch (e) { $('setupMsg').textContent = e.message; }
}
$('save').onclick = connect;
$('key').onkeydown = e => e.key === 'Enter' && connect();
$('model').onchange = e => { cfg.model = e.target.value; store.set({ cfg }); $('setupMsg').textContent = `Using ${cfg.model}.`; };
$('gear').onclick = () => { showSetup($('setup').hidden); if (!$('setup').hidden && cfg.key) connect(); };
if (!cfg.key) showSetup(true);

// ---------- the reasoning chain ----------
const add = node => { $('chain').append(node); node.scrollIntoView({ block: 'end', behavior: 'smooth' }); return node; };
const json = x => JSON.stringify(x, null, 2);
let line;
const draw = {
  question: e => add(el('div', { className: 'q', textContent: e.text })),
  query: e => { line = add(el('div', { className: 'step' }, el('b', { textContent: `Query ${e.step}` }), ` → sent the whole conversation (${e.messages} message${e.messages > 1 ? 's' : ''})`)); $('status').textContent = 'Thinking…'; },
  busy: e => { $('status').textContent = `${e.model} is ${e.why}, trying another model…`; },
  llm: e => {
    line.append(` · ${e.model} replied in ${(e.ms / 1000).toFixed(1)} s · ${e.calls.length ? `wants ${e.calls.length} tool call${e.calls.length > 1 ? 's' : ''}` : 'has the answer'}`);
    if (e.text && e.calls.length) add(el('div', { textContent: e.text }));
    if (e.calls.length) $('status').textContent = `Running ${e.calls.map(c => c.name).join(', ')}…`;
  },
  tool: e => {
    const { reason, ...args } = e.args, bad = !!e.result.error;
    add(el('div', { className: 'call' },
      el('div', { className: 'name', textContent: e.name }),
      ...(reason ? [el('div', { textContent: reason })] : []),
      el('pre', { textContent: json(args) }),
      el('details', { open: true, className: bad ? 'err' : '' }, el('summary', { textContent: bad ? 'Tool error (the agent reads this and corrects itself)' : 'Tool result' }), el('pre', { textContent: json(e.result) }))));
  },
  final: e => { add(el('div', { className: 'answer' }, ...markdown(e.text))); },
};

// just enough markdown for answers: tables, bullets, bold. Built as DOM nodes, so model text can never inject HTML.
function inline(s) { return s.replaceAll('`', '').split(/(\*\*[^*]+\*\*)/).map(p => (/^\*\*.+\*\*$/.test(p) ? el('b', { textContent: p.slice(2, -2) }) : p)); }
function markdown(text) {
  const out = [], rows = text.split('\n');
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i].trim();
    if (r.startsWith('|')) {
      const t = el('table');
      for (let head = true; rows[i]?.trim().startsWith('|'); i++) {
        if (/^[|\s:-]+$/.test(rows[i])) continue;
        t.append(el('tr', {}, ...rows[i].trim().replace(/^\||\|$/g, '').split('|').map(c => el(head ? 'th' : 'td', {}, ...inline(c.trim())))));
        head = false;
      }
      i--; out.push(t);
    } else if (/^[-*] /.test(r)) {
      const ul = el('ul');
      for (; /^[-*] /.test(rows[i]?.trim() || ''); i++) ul.append(el('li', {}, ...inline(rows[i].trim().slice(2))));
      i--; out.push(ul);
    } else if (r) out.push(el('p', {}, ...inline(/^#+ /.test(r) ? `**${r.replace(/^#+ |\*\*/g, '')}**` : r)));
  }
  return out;
}

// ---------- run ----------
async function investigate(question) {
  if (!question || abort) return;
  if (!cfg.key) { showSetup(true); $('key').focus(); return; }
  showSetup(false);
  $('examples').hidden = true;
  $('ask').value = '';
  abort = new AbortController();
  $('run').hidden = true; $('stop').hidden = false; $('new').disabled = true;
  const onEvent = e => { log.push(e); draw[e.type](e); };
  try {
    contents = (await runAgent({ ...cfg, backups: (cfg.models || []).filter(m => m !== cfg.model).slice(0, 3), question, history: contents, signal: abort.signal, onEvent })).contents;
  } catch (e) {
    const msg = e.name === 'AbortError' ? 'Stopped.' : e.message;
    log.push({ type: 'error', text: msg });
    add(el('div', { className: 'err', textContent: msg }));
  }
  abort = null;
  $('status').textContent = '';
  $('run').hidden = false; $('stop').hidden = true; $('new').disabled = false; $('log').disabled = false;
}
$('run').onclick = () => investigate($('ask').value.trim());
$('stop').onclick = () => abort?.abort();
$('ask').onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); investigate($('ask').value.trim()); } };
$('examples').append(...EXAMPLES.map(t => el('button', { textContent: t, onclick: () => investigate(t) })));
$('new').onclick = () => { contents = []; log = []; $('chain').replaceChildren($('examples')); $('examples').hidden = false; $('log').disabled = true; };

// ---------- log for the repository ----------
// One section per iteration: everything sent to the LLM, its reply, the tool calls and their results.
const code = x => `\n\`\`\`json\n${json(x)}\n\`\`\`\n`;
const cell = s => String(s).replace(/\s+/g, ' ').replaceAll('|', '\\|');
const describe = p => p.functionCall ? `tool call \`${p.functionCall.name}\`` : p.functionResponse ? `tool result \`${p.functionResponse.name}\`` : `text: "${cell(p.text || '').slice(0, 100)}"`;
const sentList = sent => sent.map((c, i) => `${i + 1}. **${c.role === 'model' ? 'LLM' : c.parts[0].functionResponse ? 'tools' : 'user'}**: ${c.parts.map(describe).join(', ')}`).join('\n');
const hideSignature = (k, v) => k === 'thoughtSignature' ? `(${v.length} characters, left out of this log)` : v;

function runMarkdown(run) {
  const of = (type, step) => run.filter(e => e.type === type && e.step === step);
  const rows = run.filter(e => e.type === 'query').map(q => {
    const llm = of('llm', q.step)[0];
    const did = !llm ? 'no reply' : llm.calls.length ? llm.calls.map(c => `\`${c.name}\``).join(', ') : llm.text ? 'final answer' : 'empty reply';
    const got = of('tool', q.step).map(t => t.result.error ? `error: ${cell(t.result.error)}` : 'ok').join(', ');
    return `| ${q.step} | ${q.messages} | ${did} | ${got || '-'} |`;
  });
  const body = run.map(e => ({
    question: () => `# ${e.text}\n\n## Iterations\n\n| Iteration | Messages sent to the LLM | LLM decided | Tool result |\n|---|---|---|---|\n${rows.join('\n')}\n\nThe system prompt and tool schemas also go with every query.\n`,
    query: () => `\n## Iteration ${e.step}\n\n### Query ${e.step} → LLM\n\nCarries all past interaction, ${e.messages} message${e.messages > 1 ? 's' : ''}:\n\n${sentList(e.sent)}\n\n<details><summary>Full messages sent in query ${e.step}</summary>\n${code(JSON.parse(JSON.stringify(e.sent, hideSignature)))}\n</details>\n`,
    busy: () => `\n_${e.model}: ${e.why}. Switched model._\n`,
    llm: () => `\n### LLM response ${e.step}\n\n${e.model}, ${e.ms} ms, ${e.tokens} tokens\n${e.calls.length ? `${e.text ? `\n${e.text}\n` : ''}${e.calls.map(c => `\n**Tool call: \`${c.name}\`**\n${code(c.args || {})}`).join('')}` : e.text ? '\nNo more tools needed: final answer below.\n' : '\nEmpty reply, so the agent asks again.\n'}`,
    tool: () => `\n**Tool result: \`${e.name}\`**\n${code(e.result)}`,
    final: () => `\n## Final answer (after ${e.steps} iterations)\n\n${e.text}\n`,
    error: () => `\n**Run ended:** ${e.text}\n`,
  })[e.type]());
  return body.join('');
}
export function logMarkdown(entries) {
  const runs = [];
  for (const e of entries) e.type === 'question' ? runs.push([e]) : runs.at(-1).push(e);
  return runs.map(runMarkdown).join('\n---\n\n');
}
$('log').onclick = () => {
  const url = URL.createObjectURL(new Blob([logMarkdown(log)], { type: 'text/markdown' }));
  el('a', { href: url, download: `whymove-log-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.md` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
};

// ---------- active price watches ----------
async function drawWatches() {
  const { watches = [] } = await store.get('watches');
  $('watches').hidden = !watches.length;
  $('watches').replaceChildren(...watches.map(w => el('div', { className: 'row watch' }, el('span', { textContent: `Watching ${w.symbol}: tell me ${w.direction} ${w.level} ${w.currency} (last ${w.last})` }),
    el('button', { textContent: 'Remove', onclick: async () => { const { watches: now = [] } = await store.get('watches'); store.set({ watches: now.filter(x => x.id !== w.id) }); } }))));
}
chrome.storage.onChanged.addListener(c => c.watches && drawWatches());
drawWatches();

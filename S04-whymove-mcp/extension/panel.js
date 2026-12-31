import { runAgent, listModels, API } from './agent.js';
import { Mcp, askPerson } from './mcp.js';
import { makeToolbox } from './toolbox.js';
import { showView } from './view.js';

const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const store = chrome.storage.local;
const EXAMPLES = [
  'Find out why Tesla stock moved in the last month, save the findings in a case file, and show them to me on a dashboard.',
  'Show me all my saved cases.',
  'Delete the Tesla case.',
];
let contents = [], log = [], abort = null;
let cfg = { base: API, ...(await store.get('cfg')).cfg };
const server = () => new Mcp({ url: cfg.server, key: cfg.serverKey, ask: approve });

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
$('gear').onclick = () => { showSetup($('setup').hidden); if (!$('setup').hidden) { if (cfg.key) connect(); if (cfg.serverKey) connectServer(); } };
async function connectServer() {
  const key = $('serverKey').value.trim() || cfg.serverKey, msg = $('serverMsg');
  if (!key) return (msg.textContent = 'Paste a key from the server window first.');
  msg.textContent = 'Checking…';
  try {
    const n = (await new Mcp({ url: cfg.server, key }).listTools()).length;
    cfg = { ...cfg, serverKey: key };
    await store.set({ cfg });
    $('serverKey').value = '';
    msg.textContent = `Connected with ${n} tools. ${key.startsWith('read_') ? 'Read-only: it can look at cases but not change them.' : 'It can save cases, and asks you before changing or deleting one.'}`;
  } catch (e) { msg.textContent = `${e.message} ${/not running/.test(e.message) ? 'Run start.bat first.' : 'Copy it again from the server window.'}`; }
}
$('saveServer').onclick = connectServer;
$('serverKey').onkeydown = e => e.key === 'Enter' && connectServer();
if (!cfg.key || !cfg.serverKey) showSetup(true);

// ---------- the reasoning chain ----------
const add = node => { $('chain').append(node); node.scrollIntoView({ block: 'end', behavior: 'smooth' }); return node; };
const json = x => JSON.stringify(x, null, 2);
let line, board; // board: the dashboard shown in this run, if any
const draw = {
  question: e => add(el('div', { className: 'q', textContent: e.text })),
  query: e => { line = add(el('div', { className: 'step' }, el('b', { textContent: `Query ${e.step}` }), ` → sent the whole conversation (${e.messages} message${e.messages > 1 ? 's' : ''})`)); $('status').textContent = 'Thinking…'; },
  busy: e => { $('status').textContent = `${e.model} is ${e.why}, trying another model…`; },
  llm: e => {
    line.append(` · ${e.model} replied in ${(e.ms / 1000).toFixed(1)} s · ${e.calls.length ? `wants ${e.calls.length} tool call${e.calls.length > 1 ? 's' : ''}` : 'has the answer'}`);
    if (e.text && e.calls.length) add(el('div', { textContent: e.text }));
    if (e.calls.length) $('status').textContent = `Running ${e.calls.map(c => c.name).join(', ')}…`;
  },
  offline: e => add(el('div', { className: 'warn', textContent: e.text })),
  approval: e => add(el('div', { className: `verdict${e.answer === 'approve' ? '' : ' no'}` }, el('b', { textContent: { approve: 'You approved', refuse: 'You refused', cancel: 'Not approved' }[e.answer] }), `\n${e.text}`)),
  dashboard: e => add(el('div', { className: 'verdict' }, el('b', { textContent: 'Used in the dashboard' }), `\n${e.name}: ${e.error || 'done'}`)),
  tool: e => {
    const { reason, ...args } = e.args, bad = !!e.result.error;
    add(el('div', { className: 'call' },
      el('div', { className: 'name' }, e.name, el('small', { textContent: e.ui || e.remote ? 'MCP server' : 'browser' })),
      ...(reason ? [el('div', { textContent: reason })] : []),
      el('pre', { textContent: json(args) }),
      el('details', { open: true, className: bad ? 'err' : '' }, el('summary', { textContent: bad ? 'Tool error (the agent reads this and corrects itself)' : 'Tool result' }), el('pre', { textContent: json(e.result) }))));
    if (e.ui) showDashboard(e.ui);
  },
  final: e => { add(el('div', { className: 'answer' }, ...markdown(e.text))); if (board) { const b = board; setTimeout(() => b.scrollIntoView({ block: 'start', behavior: 'smooth' }), 400); } },
};

// ---------- approvals and dashboards ----------
// Events outside a run (a click in the dashboard) are shown too, and logged once there is a log.
function record(e) { if (log.length) log.push(e); draw[e.type](e); }
async function approve(text, options) {
  const answer = await askPerson(text, options);
  record({ type: 'approval', text, answer });
  return answer;
}
async function showDashboard({ tool, args, raw }) {
  const box = board = add(el('div', { className: 'ui' }, el('div', { className: 'bar' }, 'Dashboard', el('button', { textContent: 'Open in a tab', onclick: () => chrome.tabs.create({ url: `dashboard.html${args.case_id ? `?case=${encodeURIComponent(args.case_id)}` : ''}` }) }))));
  try {
    const mcp = server();
    await mcp.listTools();
    await showView(box, { mcp, tool, args, result: raw, onMessage: suggest, onCall: (name, a, r) => name !== 'show_dashboard' && record({ type: 'dashboard', name, args: a, error: r.isError ? r.content[0].text.split(' What to do next:')[0] : '' }) });
  } catch (e) { box.append(el('p', { className: 'err', textContent: `The dashboard could not be shown. ${e.message}` })); }
}
// A dashboard button only fills in the question. The person still presses Investigate.
function suggest(text) { $('ask').value = text; $('ask').focus(); }
async function takeDraft() {
  const { draft } = await chrome.storage.session.get('draft');
  if (!draft) return;
  await chrome.storage.session.remove('draft');
  if (Date.now() - draft.at < 600000) suggest(draft.text);
}
chrome.storage.session.onChanged.addListener(c => c.draft?.newValue && takeDraft());
takeDraft();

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
const local = new Set(['calculate', 'read_open_page', 'watch_price']);
async function investigate(question) {
  if (!question || abort) return;
  if (!cfg.key) { showSetup(true); $('key').focus(); return; }
  showSetup(false);
  $('examples').hidden = true;
  $('ask').value = '';
  abort = new AbortController();
  $('run').hidden = true; $('stop').hidden = false; $('new').disabled = true;
  board = null;
  let asked = false; // the question is shown once, even when the server warning comes first
  const onEvent = e => { if (e.type === 'question' && asked) return; if (e.type === 'tool') e.remote = !local.has(e.name); log.push(e); draw[e.type](e); };
  try {
    let mcp = server(), note = '';
    try { await mcp.listTools(abort.signal); } catch (e) {
      abort.signal.throwIfAborted();
      mcp = null;
      note = `The case server is not available (${e.message}) Prices, news, case files and dashboards cannot be used now. If the task needs them, say so and tell the user how to fix it: start the server with start.bat, or check the server key in Settings.`;
      onEvent({ type: 'question', text: question }); asked = true;
      onEvent({ type: 'offline', text: `${e.message} ${/not running/.test(e.message) ? 'Start it with start.bat to use prices, news, case files and dashboards.' : 'Check the server key in Settings.'}` });
    }
    contents = (await runAgent({ ...cfg, toolbox: makeToolbox(mcp), note, backups: (cfg.models || []).filter(m => m !== cfg.model).slice(0, 3), question, history: contents, signal: abort.signal, onEvent })).contents;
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
    offline: () => `\n_${e.text}_\n`,
    approval: () => `\n**Approval asked by the server:** ${e.text.replaceAll('\n', ' ')}\n\n**The user:** ${{ approve: 'approved', refuse: 'refused', cancel: 'closed the question without approving' }[e.answer]}\n`,
    dashboard: () => `\n**The user clicked in the dashboard:** \`${e.name}\`${e.error ? `, refused: ${e.error}` : ', done'}\n`,
    tool: () => `\n**Tool result: \`${e.name}\`** (${e.remote ? 'MCP server' : 'browser tool'})\n${code(e.result)}${e.ui ? '\n_The Prefab dashboard was shown to the user._\n' : ''}`,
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

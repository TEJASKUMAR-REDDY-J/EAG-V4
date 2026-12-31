// A small MCP client (protocol 2026-07-28, Streamable HTTP). When the server asks for the user's approval, `ask` shows
// the question to the person. The model never sees the question and cannot answer it.
export const SERVER = 'http://127.0.0.1:8787/mcp';
const VERSION = '2026-07-28';
const META = {
  'io.modelcontextprotocol/protocolVersion': VERSION,
  'io.modelcontextprotocol/clientInfo': { name: 'whymove-plugin', version: '2.0.0' },
  'io.modelcontextprotocol/clientCapabilities': { elicitation: { form: {} }, extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } },
};
export class McpError extends Error { constructor(message, hint) { super(message); this.hint = hint; } }

const pages = new Map();

export class Mcp {
  constructor({ url = SERVER, key = '', ask = async () => 'cancel' }) { Object.assign(this, { url, key: key.trim(), ask, tools: [], id: 0 }); }

  async rpc(method, params = {}, { name, signal, wait = 60000 } = {}) {
    const ctl = new AbortController(), stop = () => ctl.abort(), timer = setTimeout(stop, wait);
    if (signal?.aborted) stop();
    signal?.addEventListener('abort', stop);
    let res, text;
    try {
      res = await fetch(this.url, {
        method: 'POST', signal: ctl.signal,
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${this.key}`, 'mcp-protocol-version': VERSION, 'mcp-method': method, ...(name ? { 'mcp-name': name } : {}) },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++this.id, method, params: { ...params, _meta: META } }),
      });
      text = await res.text();
    } catch {
      signal?.throwIfAborted();
      if (ctl.signal.aborted) throw new McpError(`The case server did not answer within ${wait / 1000} seconds.`, 'The action may or may not have happened. Check with list_cases or read_case before trying again.');
      throw new McpError('The case server is not running.', 'Tell the user to start it (start.bat, or "python -m server.main") and ask again.');
    } finally { clearTimeout(timer); signal?.removeEventListener('abort', stop); }
    if (res.status === 401) throw new McpError('The case server did not accept the server key.', 'Tell the user to open Settings and paste a key from the server window.');
    let msg;
    try { msg = /event-stream/.test(res.headers.get('content-type')) ? text.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => JSON.parse(l.slice(5))).findLast(m => 'id' in m) : JSON.parse(text); } catch { /* handled below */ }
    if (msg?.error) throw new McpError(msg.error.message, 'The server refused this request. Do not repeat it unchanged.');
    if (!msg?.result) throw new McpError(`The case server answered ${res.status} without a usable reply.`, 'Tell the user to restart the case server.');
    return msg.result;
  }

  async listTools(signal) {
    const tools = []; let cursor;
    do { const r = await this.rpc('tools/list', cursor ? { cursor } : {}, { signal, wait: 8000 }); tools.push(...r.tools); cursor = r.nextCursor; } while (cursor);
    return (this.tools = tools);
  }

  // Returns the raw MCP result: { content, structuredContent, isError }.
  async callTool(name, args, { signal } = {}) {
    if (!this.tools.some(t => t.name === name)) throw new McpError(`The case server has no tool called "${name}".`, `Use one of: ${this.tools.map(t => t.name).join(', ')}.`);
    let answers = {};
    for (let round = 0; round < 5; round++) {
      const r = await this.rpc('tools/call', { name, arguments: args, ...answers }, { name, signal });
      if (r.resultType !== 'input_required') return r;
      const inputResponses = {};
      for (const [k, q] of Object.entries(r.inputRequests || {})) {
        const say = q.method === 'elicitation/create' ? await this.ask(String(q.params.message), { tool: name, signal }) : 'cancel';
        inputResponses[k] = say === 'approve' ? { action: 'accept', content: { approve: true } } : { action: say === 'refuse' ? 'decline' : 'cancel' };
      }
      answers = { inputResponses, requestState: r.requestState };
    }
    throw new McpError('The case server kept asking questions.', 'Stop and tell the user.');
  }

  // The UI code a tool wants its result shown with (ui:// resource), fetched once.
  uiOf(name) { const m = this.tools.find(t => t.name === name)?._meta; return m?.ui?.resourceUri; }
  async page(uri) {
    const at = this.url + uri; // several MB, so it is kept while the panel is open
    if (!pages.has(at)) pages.set(at, (await this.rpc('resources/read', { uri }, { name: uri })).contents[0].text);
    return pages.get(at);
  }
}

// The approval dialog. Questions wait in line, so two can never overlap. Resolves to 'approve', 'refuse' or 'cancel'.
let line = Promise.resolve();
export function askPerson(message, { tool, signal, seconds = 120 } = {}) {
  const show = () => new Promise(done => {
    if (signal?.aborted) return done('cancel');
    const make = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
    const [head, ...rest] = message.split('\n');
    const no = make('button', { type: 'button', textContent: 'Keep as is' }), yes = make('button', { type: 'button', className: 'danger', textContent: tool === 'delete_case' ? 'Delete' : 'Approve' });
    const box = make('dialog', { className: 'approval' }, make('h2', { textContent: 'Your approval is needed' }), make('p', { className: 'ask', textContent: head }), ...rest.map(t => make('p', { textContent: t })),
      make('p', { className: 'muted', textContent: `Requested through ${tool}. Nothing changes unless you approve.` }), make('div', { className: 'buttons' }, no, yes));
    const end = say => { clearTimeout(timer); signal?.removeEventListener('abort', cancel); box.close(); box.remove(); done(say); }, cancel = () => end('cancel');
    const timer = setTimeout(cancel, seconds * 1000);
    signal?.addEventListener('abort', cancel);
    no.onclick = () => end('refuse'); yes.onclick = () => end('approve');
    box.oncancel = e => { e.preventDefault(); cancel(); }; // Esc
    document.body.append(box); box.showModal(); no.focus(); // the safe choice has the focus
  });
  const answer = line.then(show);
  line = answer.catch(() => {});
  return answer;
}

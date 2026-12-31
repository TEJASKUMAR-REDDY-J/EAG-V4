// Starts the real MCP server (own data folder, own port) and the real extension in a throwaway Chrome profile.
import { writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const env = Object.fromEntries((existsSync(path.join(ROOT, '.env')) ? readFileSync(path.join(ROOT, '.env'), 'utf8') : '').split(/\r?\n/).filter(l => l.includes('=')).map(l => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '')]));

export async function start({ port, profile = '.test-profile', headless = true, size = [420, 900], scale = 1 }) {
  const PROFILE = path.join(ROOT, profile), DATA = path.join(PROFILE, 'server-data');
  rmSync(PROFILE, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  const url = `http://127.0.0.1:${port}/mcp`;
  let py, serverLog = '';
  const startServer = async () => {
    if (await fetch(url).then(() => true, () => false)) throw new Error(`port ${port} is still in use by another server`);
    py = spawn(path.join(ROOT, '.venv/Scripts/python.exe'), ['-m', 'server.main'], { cwd: ROOT, env: { ...process.env, WHYMOVE_DATA: DATA, WHYMOVE_PORT: String(port), PYTHONIOENCODING: 'utf-8' } });
    for (const s of [py.stdout, py.stderr]) s.on('data', d => (serverLog += d));
    for (let i = 0; i < 150; i++) { try { await fetch(url); return; } catch { await sleep(200); } }
    throw new Error(`the MCP server did not start: ${serverLog}`);
  };
  const stopServer = async () => { py.kill(); await sleep(500); };
  await startServer();
  const keys = JSON.parse(readFileSync(path.join(DATA, 'keys.json'), 'utf8'));

  const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'].find(existsSync);
  const chrome = spawn(CHROME, [`--user-data-dir=${PROFILE}/chrome`, '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', '--no-first-run', `--force-device-scale-factor=${scale}`, ...(headless ? ['--headless=new'] : []), 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  let seq = 0, buf = ''; const waiting = new Map(), errors = [], worlds = new Map(); // worlds: every page and frame we can run code in
  chrome.stdio[4].on('data', c => {
    buf += c;
    for (let i; (i = buf.indexOf('\0')) >= 0; buf = buf.slice(i + 1)) {
      const m = JSON.parse(buf.slice(0, i)), key = id => `${m.sessionId}/${id}`;
      if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
      if (m.method === 'Runtime.executionContextCreated') worlds.set(key(m.params.context.id), { s: m.sessionId, contextId: m.params.context.id });
      if (m.method === 'Runtime.executionContextDestroyed') worlds.delete(key(m.params.executionContextId));
      if (m.method === 'Target.attachedToTarget') { const s = m.params.sessionId; send('Runtime.enable', {}, s).catch(() => {}); send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, s).catch(() => {}); }
      const p = waiting.get(m.id); if (p) { waiting.delete(m.id); m.error ? p[1](new Error(m.error.message)) : p[0](m.result); }
    }
  });
  const send = (method, params = {}, sessionId) => new Promise((a, b) => { waiting.set(++seq, [a, b]); chrome.stdio[3].write(JSON.stringify({ id: seq, method, params, sessionId }) + '\0'); });
  const ev = async (s, expression, contextId) => { const r = await send('Runtime.evaluate', { expression, contextId, awaitPromise: true, returnByValue: true, userGesture: true }, s); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description); return r.result.value; };
  const until = async (test, what, ms = 60000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) { const v = await test(); if (v) return v; } throw new Error(`timed out: ${what}`); };
  const open = async (link, w, h) => {
    const { targetId } = await send('Target.createTarget', { url: link });
    const { sessionId: s } = await send('Target.attachToTarget', { targetId, flatten: true });
    if (w) await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 0, mobile: false }, s);
    await sleep(700); return { s, targetId };
  };
  // run code in the newest Prefab frame whose text contains `text`
  const frame = async (js, text = '') => {
    for (const w of [...worlds.values()].reverse()) {
      try { if (await ev(w.s, `location.pathname.endsWith('sandbox.html') && !!document.querySelector('.pf-app-root') && document.body.innerText.includes(${JSON.stringify(text)})`, w.contextId)) return { value: await ev(w.s, js, w.contextId) }; } catch { /* the frame is gone */ }
    }
  };
  const shot = async (s, f) => writeFileSync(path.join(ROOT, f), Buffer.from((await send('Page.captureScreenshot', { format: 'png' }, s)).data, 'base64'));
  await sleep(1000);
  const { id } = await send('Extensions.loadUnpacked', { path: path.join(ROOT, 'extension') });
  const { s, targetId } = await open(`chrome-extension://${id}/panel.html`, ...size);
  const setCfg = async cfg => { await ev(s, `chrome.storage.local.get('cfg').then(x => chrome.storage.local.set({ cfg: { ...x.cfg, ...${JSON.stringify(cfg)} } }))`); await send('Page.reload', {}, s); await sleep(1000); };
  const close = async () => {
    try { await Promise.race([send('Browser.close'), sleep(2000)]); } catch { /* closing anyway */ }
    chrome.kill(); py.kill(); await sleep(700);
    rmSync(PROFILE, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); // keys only ever lived in this folder
  };
  // the exported log, instead of downloading it
  const exportLog = () => ev(s, `(async () => { let blob; const o = URL.createObjectURL, c = HTMLAnchorElement.prototype.click; URL.createObjectURL = b => o.call(URL, blob = b); HTMLAnchorElement.prototype.click = () => {}; document.getElementById('log').click(); URL.createObjectURL = o; HTMLAnchorElement.prototype.click = c; return blob.text(); })()`);
  return { id, s, targetId, url, keys, DATA, errors, worlds, send, ev, until, open, frame, shot, setCfg, exportLog, startServer, stopServer, close, serverLog: () => serverLog };
}

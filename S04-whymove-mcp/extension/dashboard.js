// The same dashboard in a full browser tab. It asks the server again, so it always shows the latest version of the case.
import { Mcp, askPerson } from './mcp.js';
import { showView } from './view.js';

const msg = document.getElementById('msg'), id = new URLSearchParams(location.search).get('case');
try {
  const { cfg = {} } = await chrome.storage.local.get('cfg');
  const mcp = new Mcp({ url: cfg.server, key: cfg.serverKey, ask: askPerson }), args = id ? { case_id: id } : {};
  await mcp.listTools();
  const result = await mcp.callTool('show_dashboard', args);
  if (result.isError) throw new Error(result.content[0].text.split(' What to do next:')[0]);
  await showView(document.body, { mcp, tool: 'show_dashboard', args, result, full: true, onMessage: async text => {
    await chrome.storage.session.set({ draft: { text, at: Date.now() } });
    msg.textContent = 'Your question is ready in the WhyMove side panel. Open it to send.'; msg.hidden = false;
  } });
  msg.hidden = true;
} catch (e) { msg.textContent = `${e.message} ${/not running/.test(e.message) ? 'Start it, then reload this page.' : ''}`; msg.className = 'err'; }

// Hosts one MCP App (a Prefab UI) in a sandboxed frame, and passes its requests on.


const dark = matchMedia('(prefers-color-scheme: dark)');

// onMessage(text): the user pressed an "ask the agent" button. onCall(name, args, result): the UI used a tool.
export async function showView(place, { mcp, tool, args = {}, result, full = false, onMessage = () => {}, onCall = () => {} }) {
  const html = await mcp.page(mcp.uiOf(tool));
  const frame = Object.assign(document.createElement('iframe'), { src: 'sandbox.html', title: 'Dashboard', className: 'app' });
  const post = m => frame.contentWindow?.postMessage({ jsonrpc: '2.0', ...m }, '*');
  const context = () => ({ theme: dark.matches ? 'dark' : 'light', displayMode: full ? 'fullscreen' : 'inline', availableDisplayModes: [full ? 'fullscreen' : 'inline'], locale: navigator.language, platform: 'desktop' });

  const handlers = {
    'ui/initialize': p => ({ protocolVersion: p.protocolVersion, hostInfo: { name: 'WhyMove', version: '2.0.0' }, hostCapabilities: { openLinks: {}, serverTools: {}, message: { text: {} } }, hostContext: context() }),
    ping: () => ({}),
    'ui/open-link': async ({ url }) => {
      if (!/^https?:\/\//i.test(url)) throw new Error('Only web links can be opened.');
      await chrome.tabs.create({ url }); return {};
    },
    'ui/message': ({ content }) => { onMessage([content].flat().map(c => c?.text || '').join(' ').slice(0, 600)); return {}; },
    'tools/call': async ({ name, arguments: a = {} }) => {
      let r;
      try { r = await mcp.callTool(name, a); } catch (e) { r = { isError: true, content: [{ type: 'text', text: `${e.message} ${e.hint || ''}` }] }; }
      onCall(name, a, r);
      return r;
    },
  };
  const listen = async e => {
    if (!frame.isConnected) return removeEventListener('message', listen);
    if (e.source !== frame.contentWindow || e.data?.jsonrpc !== '2.0') return; // only this frame may talk to us
    const { id, method, params = {} } = e.data;
    if (method === 'ui/notifications/initialized') {
      post({ method: 'ui/notifications/tool-input', params: { arguments: args } });
      post({ method: 'ui/notifications/tool-result', params: { content: result.content, structuredContent: result.structuredContent } });
      frame.dataset.ready = '1';
    } else if (method === 'ui/notifications/size-changed' && !full && params.height > 0) frame.style.height = `${Math.min(6000, Math.ceil(params.height))}px`;
    else if (method && id !== undefined) {
      try {
        if (!Object.hasOwn(handlers, method)) return post({ id, error: { code: -32601, message: `${method} is not supported here.` } });
        post({ id, result: await handlers[method](params) });
      } catch (err) { post({ id, error: { code: -32000, message: err.message } }); }
    }
  };
  addEventListener('message', listen);
  dark.addEventListener('change', () => post({ method: 'ui/notifications/host-context-changed', params: context() }));
  frame.onload = () => { frame.onload = null; frame.contentWindow.postMessage({ html }, '*'); };
  place.append(frame);
  return frame;
}


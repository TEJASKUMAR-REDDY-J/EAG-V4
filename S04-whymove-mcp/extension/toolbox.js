// One toolbox for the agent: browser tools from tools.js plus whatever the MCP server offers.
import { declarations, runTool } from './tools.js';

const REASON = { type: 'string', description: 'One short sentence: why you are calling this now and what you expect to learn.' };

// Gemini takes JSON Schema as is. `reason` is added for the reasoning chain and removed again before the server is called.
function declare(t) {
  const s = t.inputSchema || { type: 'object' };
  return { name: t.name, description: t.description || t.title || t.name, parametersJsonSchema: { ...s, type: 'object', properties: { reason: REASON, ...s.properties }, required: ['reason', ...(s.required || [])] } };
}
const forModel = t => (t._meta?.ui?.visibility || ['model']).includes('model');

// mcp = null when the server is offline: the browser tools still work.
export function makeToolbox(mcp) {
  const local = new Set(declarations.map(d => d.name)), remote = (mcp?.tools || []).filter(t => forModel(t) && !local.has(t.name)), names = new Set(remote.map(t => t.name));
  return {
    declarations: [...declarations, ...remote.map(declare)],
    async run(name, args, { signal } = {}) {
      if (!names.has(name)) {
        const result = await runTool(name, args);
        if (/no tool called/.test(result.error || '')) result.hint = `Available tools: ${[...local, ...names].join(', ')}.`;
        return { result };
      }
      const { reason, ...input } = args;
      try {
        const r = await mcp.callTool(name, input, { signal }), text = (r.content || []).map(c => c.text || '').join('\n');
        if (r.isError) { const [error, hint] = text.split(' What to do next: '); return { result: { error, hint: hint || 'Check the arguments, or continue without this tool and say so.' } }; }
        if (mcp.uiOf(name) && r.structuredContent) return { result: { shown: text }, ui: { tool: name, args: input, raw: r } }; // the model gets the sentence, the person gets the UI
        return { result: r.structuredContent || { text } };
      } catch (e) {
        signal?.throwIfAborted();
        return { result: { error: e.message, hint: e.hint || 'Continue without this tool and say so.' } };
      }
    },
  };
}

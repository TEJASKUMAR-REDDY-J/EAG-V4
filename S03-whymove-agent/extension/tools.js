// The agent's five tools. Each has a clear name, a described schema, and errors that say how to fix the call.
// Every schema also asks for `reason`, so the reasoning chain can show WHY each tool was called.

const REASON = { type: 'STRING', description: 'One short sentence: why you are calling this now and what you expect to learn.' };
const tool = (name, description, properties, required, run) => ({
  declaration: { name, description, parameters: { type: 'OBJECT', properties: { reason: REASON, ...properties }, required: ['reason', ...required] } }, run,
});
class ToolError extends Error { constructor(message, hint) { super(message); this.hint = hint; } }

// ---------- 1. calculate: a small safe maths parser (no eval) ----------
const FUNCS = {
  exp: Math.exp, ln: Math.log, log10: Math.log10, sqrt: Math.sqrt, abs: Math.abs, sin: Math.sin, cos: Math.cos, tan: Math.tan,
  round: (x, d = 0) => Math.round(x * 10 ** d) / 10 ** d, min: Math.min, max: Math.max,
  sum: (...a) => a.reduce((x, y) => x + y, 0), mean: (...a) => a.reduce((x, y) => x + y, 0) / a.length,
};
export function calculate(src) {
  const toks = [];
  const re = /\s*(?:(\d+\.?\d*(?:e[+-]?\d+)?|\.\d+)|([a-z_]\w*)|([-+*/%^(),]))/iy;
  while (re.lastIndex < src.trimEnd().length) {
    const at = re.lastIndex, m = re.exec(src);
    if (!m) throw new ToolError(`Unexpected character "${src.slice(at).trim()[0]}" at position ${at + 1}.`, 'Use only numbers, + - * / % ^, brackets, commas and function names. No $ signs or thousands separators.');
    toks.push({ v: m[1] !== undefined ? parseFloat(m[1]) : (m[2]?.toLowerCase() ?? m[3]), num: m[1] !== undefined, id: m[2] !== undefined });
  }
  let i = 0;
  const is = v => toks[i] && !toks[i].num && toks[i].v === v;
  const need = v => { if (!is(v)) throw new ToolError(`Expected "${v}" ${toks[i] ? `before "${toks[i].v}"` : 'at the end'}.`, 'Check that every bracket is closed, e.g. sum(exp(1), exp(2)).'); i++; };
  const add = () => { let x = mul(); while (is('+') || is('-')) x = toks[i++].v === '+' ? x + mul() : x - mul(); return x; };
  const mul = () => { let x = unary(); while (is('*') || is('/') || is('%')) { const o = toks[i++].v, y = unary(); x = o === '*' ? x * y : o === '/' ? x / y : x % y; } return x; };
  const unary = () => { if (is('-')) { i++; return -unary(); } if (is('+')) { i++; return unary(); } return pow(); };
  const pow = () => { const x = atom(); if (is('^')) { i++; return x ** unary(); } return x; };
  const atom = () => {
    const t = toks[i];
    if (!t) throw new ToolError('The expression ends too early.', 'Finish the expression, e.g. (394.02 - 385.46) / 385.46 * 100.');
    i++;
    if (t.num) return t.v;
    if (t.v === '(') { const x = add(); need(')'); return x; }
    if (t.id && t.v === 'pi') return Math.PI;
    if (t.id && t.v === 'e') return Math.E;
    if (t.id && Object.hasOwn(FUNCS, t.v)) { need('('); const a = [add()]; while (is(',')) { i++; a.push(add()); } need(')'); return FUNCS[t.v](...a); }
    throw new ToolError(`"${t.v}" is not something I can calculate.`, `Allowed functions: ${Object.keys(FUNCS).join(', ')}. Constants: pi, e.`);
  };
  const x = add();
  if (i < toks.length) throw new ToolError(`Unexpected "${toks[i].v}" after a complete expression.`, 'Put an operator between values, e.g. 2 * (3 + 4).');
  if (!Number.isFinite(x)) throw new ToolError('The result is not a finite number.', 'Check for division by zero, or the log or root of a negative number.');
  return x;
}

// ---------- 2. prices (Yahoo Finance chart data, no key) ----------
async function get(url, what) {
  let res;
  try { res = await fetch(url, { signal: AbortSignal.timeout(20000) }); } catch { throw new ToolError(`Could not reach ${what}.`, 'It may be a temporary network problem. Try once more, or continue without it and say so.'); }
  return res;
}
async function chart(symbol, days) {
  const sym = symbol.trim().toUpperCase(), now = Math.floor(Date.now() / 1000);
  // 10 extra days so the first row has a previous close to compare with
  const res = await get(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?period1=${now - (days + 10) * 86400}&period2=${now}&interval=1d`, 'the price service');
  const r = (await res.json().catch(() => null))?.chart?.result?.[0];
  if (!r) {
    if (res.status === 429) throw new ToolError('The price service is busy (429).', 'Wait and try once more, or tell the user prices are unavailable right now.');
    throw new ToolError(`No price data for "${sym}".`, 'Use a Yahoo Finance ticker, not a company name: Tesla = TSLA, Infosys on NSE = INFY.NS, Reliance on BSE = RELIANCE.BO, Bitcoin = BTC-USD, Nifty 50 = ^NSEI.');
  }
  return r;
}
export function toRows(r, days) {
  const day = t => new Date((t + (r.meta.gmtoffset || 0)) * 1000).toISOString().slice(0, 10); // the exchange's own date
  const closes = (r.timestamp || []).map((t, i) => [day(t), r.indicators.quote[0].close[i]]).filter(([, c]) => c != null);
  const from = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);
  return closes.map(([date, c], i) => ({ date, close: +c.toFixed(2), change_pct: i ? +((c / closes[i - 1][1] - 1) * 100).toFixed(2) : null })).filter(x => x.date >= from);
}
export async function currentPrice(symbol) {
  const { meta } = await chart(symbol, 5);
  return { symbol: meta.symbol, name: meta.longName || meta.shortName || meta.symbol, price: meta.regularMarketPrice, currency: meta.currency };
}

// ---------- 3. news (Google News RSS, no key) ----------
const unescape = s => s.replace(/<!\[CDATA\[|\]\]>/g, '').replace(/&(lt|gt|quot|apos|#39|amp);/g, (_, k) => ({ lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", amp: '&' })[k]);
export function parseNews(xml, from, to, limit) {
  const pick = (item, tag) => unescape(item.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`))?.[1] || '').trim();
  const seen = new Set(), perDay = {};
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, it]) => {
    const source = pick(it, 'source'), d = new Date(pick(it, 'pubDate'));
    return { date: isNaN(d) ? '' : d.toISOString().slice(0, 10), title: pick(it, 'title').replace(` - ${source}`, ''), source };
  }).filter(n => n.date >= from && n.date <= to && !seen.has(n.title) && seen.add(n.title))
    .filter(n => (perDay[n.date] = (perDay[n.date] || 0) + 1) <= 3) // spread over days instead of 15 copies of one story
    .slice(0, limit).sort((a, b) => a.date.localeCompare(b.date));
}
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(new Date(s));

// ---------- the tools ----------
const TOOLS = [
  tool('calculate', 'Evaluate a maths expression exactly. Use it for ALL arithmetic: percentages, averages, sums, exponentials. Supports + - * / % ^, brackets, pi, e, and exp, ln, log10, sqrt, abs, sin, cos, tan, round(x, digits), min, max, sum(a, b, ...), mean(a, b, ...).',
    { expression: { type: 'STRING', description: 'e.g. "sum(exp(0), exp(1), exp(1))" or "(394.02 - 385.46) / 385.46 * 100"' } }, ['expression'],
    ({ expression }) => ({ expression, result: calculate(expression) })),

  tool('get_price_history', 'Daily closing prices for one stock, index or crypto, with the % change of each trading day and the biggest moves. Days with no row are days the market was closed.',
    { symbol: { type: 'STRING', description: 'Yahoo Finance ticker, e.g. TSLA, INFY.NS (NSE), RELIANCE.BO (BSE), BTC-USD, ^NSEI' }, days: { type: 'INTEGER', description: 'How many calendar days back from today, 2 to 90. Use 30 for "the last month".' } }, ['symbol', 'days'],
    async ({ symbol, days }) => {
      if (days < 2 || days > 90) throw new ToolError(`days must be between 2 and 90, got ${days}.`, 'Use 7 for a week, 30 for a month, 90 for a quarter.');
      const r = await chart(symbol, days), rows = toRows(r, days);
      if (!rows.length) throw new ToolError(`No trading days for ${symbol} in the last ${days} days.`, 'Ask for more days; the market may have been closed.');
      return { symbol: r.meta.symbol, name: r.meta.longName || r.meta.shortName, currency: r.meta.currency, rows,
        biggest_moves: [...rows].filter(x => x.change_pct != null).sort((a, b) => Math.abs(b.change_pct) - Math.abs(a.change_pct)).slice(0, 4),
        note: 'The last row may be a trading day that is still open.' };
    }),

  tool('search_news', 'Search news headlines about a topic between two dates. Returns the publish date (UTC), headline and source, at most 3 per day. For the cause of one price move, search from the day before to the day of the move.',
    { query: { type: 'STRING', description: 'Company name plus a topic, e.g. "Tesla deliveries". Plain words work better than tickers.' }, from_date: { type: 'STRING', description: 'First day, YYYY-MM-DD' }, to_date: { type: 'STRING', description: 'Last day (included), YYYY-MM-DD' }, limit: { type: 'INTEGER', description: 'Most headlines to return, 1 to 20. Default 10.' } }, ['query', 'from_date', 'to_date'],
    async ({ query, from_date, to_date, limit = 10 }) => {
      for (const [k, v] of [['from_date', from_date], ['to_date', to_date]]) if (!isDate(v)) throw new ToolError(`${k} "${v}" is not a valid date.`, 'Write dates as YYYY-MM-DD, e.g. 2026-12-01.');
      if (from_date > to_date) throw new ToolError(`from_date ${from_date} is after to_date ${to_date}.`, 'Swap the two dates.');
      const shift = (d, n) => new Date(new Date(d).getTime() + n * 864e5).toISOString().slice(0, 10);
      const q = `${query} after:${shift(from_date, -1)} before:${shift(to_date, 1)}`;
      const res = await get(`https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`, 'the news service');
      if (!res.ok) throw new ToolError(`The news service answered ${res.status}.`, 'Try once more, or continue without news and say so.');
      const articles = parseNews(await res.text(), from_date, to_date, Math.min(20, Math.max(1, limit)));
      return articles.length ? { query, articles } : { query, articles, hint: 'No headlines found. Try fewer or simpler words, or a wider date range.' };
    }),

  tool('read_open_page', 'Read the text of the web page the user has open in the current tab. Use it when they say "this page", "this article" or "this stock" without naming it.',
    {}, [],
    async () => {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      try {
        const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => ({ url: location.href, title: document.title, text: (document.querySelector('article, main') || document.body).innerText.replace(/\s+/g, ' ').slice(0, 8000) }) });
        return result;
      } catch { throw new ToolError('Chrome does not let extensions read this tab.', 'Browser pages, the Web Store and some PDFs are blocked. Ask the user to open a normal web page, or to name the company.'); }
    }),

  tool('watch_price', 'Keep watching a price after this conversation ends. It is checked every minute while Chrome is running, and the user gets one desktop notification when the price crosses the level. Only use it when the user asks to be told, alerted or notified.',
    { symbol: { type: 'STRING', description: 'Yahoo Finance ticker, e.g. TSLA or BTC-USD' }, direction: { type: 'STRING', enum: ['above', 'below'], description: 'Notify when the price goes above or below the level' }, level: { type: 'NUMBER', description: 'The price level, in the currency of the stock' } }, ['symbol', 'direction', 'level'],
    async ({ symbol, direction, level }) => {
      if (level <= 0) throw new ToolError(`level must be more than 0, got ${level}.`, 'Give a price, not a percentage. Use get_price_history and calculate to turn a % into a price.');
      const now = await currentPrice(symbol);
      if (crossed(now.price, direction, level)) throw new ToolError(`${now.symbol} is already ${direction} ${level} (it is at ${now.price} ${now.currency}).`, 'Tell the user, or ask which other level they want.');
      const { watches = [] } = await chrome.storage.local.get('watches');
      const id = `${now.symbol}-${direction}-${level}`;
      await chrome.storage.local.set({ watches: [...watches.filter(w => w.id !== id), { id, symbol: now.symbol, name: now.name, currency: now.currency, direction, level, last: now.price }] });
      return { watching: true, symbol: now.symbol, price_now: now.price, currency: now.currency, notify_when: `${direction} ${level}` };
    }),
];
export const crossed = (price, direction, level) => (direction === 'above' ? price >= level : price <= level);

export const declarations = TOOLS.map(t => t.declaration);

// Check the arguments, run the tool, and always return an object the model can read (never throw).
export async function runTool(name, args) {
  const t = TOOLS.find(x => x.declaration.name === name);
  if (!t) return { error: `There is no tool called "${name}".`, hint: `Available tools: ${declarations.map(d => d.name).join(', ')}.` };
  const { properties, required } = t.declaration.parameters;
  const type = { STRING: v => typeof v === 'string', NUMBER: v => typeof v === 'number' && isFinite(v), INTEGER: v => Number.isInteger(v) };
  for (const [k, p] of Object.entries(properties)) {
    if (k === 'reason') continue; // shown to the user, never worth failing a call over
    if (args[k] === undefined) { if (required.includes(k)) return { error: `Missing argument "${k}".`, hint: p.description }; continue; }
    if (!type[p.type](args[k])) return { error: `"${k}" must be ${p.type.toLowerCase()}, got ${JSON.stringify(args[k])}.`, hint: p.description };
    if (p.enum && !p.enum.includes(args[k])) return { error: `"${k}" must be one of: ${p.enum.join(', ')}. Got "${args[k]}".`, hint: p.description };
  }
  try { return await t.run(args); }
  catch (e) { return { error: e.message, hint: e.hint || 'This is unexpected. Try once more, or continue without this tool and say so.' }; }
}

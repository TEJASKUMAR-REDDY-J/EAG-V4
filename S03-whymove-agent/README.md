# WhyMove: the price detective agent

A Chrome side-panel agent. Ask why a stock moved and it investigates in steps: it fetches real prices, searches news around the big moves, does the maths with a tool, and shows every step. It can also keep watching a price and notify you when it crosses a level.

An LLM alone would guess these prices, dates and sums. Here they come from tools.

## The loop
```
Query 1 (question)                         -> LLM asks for a tool -> tool result
Query 2 (question + call + result)         -> LLM asks for a tool -> tool result
Query 3 (everything so far)                -> ... -> final answer
```
Each query sends the whole conversation so far. The loop is in [`extension/agent.js`](extension/agent.js) and stops after 10 queries at most. If a model is busy or silent, the run carries on with a backup model.

## Tools
All in [`extension/tools.js`](extension/tools.js). Each has a described schema, a `reason` the agent must give (shown in the panel), and errors with a hint that the agent reads to correct itself.

| Tool | What it does | Example of a helpful error |
|---|---|---|
| `calculate` | Exact arithmetic with a small safe parser (no `eval`) | `"fib(6)"` → lists the functions it does allow |
| `get_price_history` | Daily closes, % change per day, biggest moves | `"Tesla Inc"` → "Use a ticker: Tesla = TSLA, Infosys on NSE = INFY.NS" |
| `search_news` | Headlines between two dates | `"1 Dec"` → "Write dates as YYYY-MM-DD" |
| `read_open_page` | Text of the tab you have open | blocked page → "ask the user to open a normal web page" |
| `watch_price` | Checks a price every minute, sends one notification when it crosses | already crossed → tells the agent the current price |

## Which tools the agent used
From real runs with `gemini-3.5-flash-lite`. Full logs, iteration by iteration (what each query sent, the LLM response, tool calls and results): [example 1](logs/example-1.md), [example 2](logs/example-2.md), [example 3](logs/example-3.md), in the same order as the table.

| Example | Tools, in order | Iterations | Answer |
|---|---|---|---|
| Find news about Tesla for the last month and link each news date to the price movement on that date | `get_price_history` → `search_news` ×4 (one per big move) | 3 | Table of 4 moves with likely causes, e.g. 7 Dec 2026: −10.36%, SpaceX merger talks called off |
| Calculate the sum of the exponential values of the first 6 Fibonacci numbers | `calculate` | 2 | ≈ 3162.28 (for 1, 1, 2, 3, 5, 8) |
| Watch Bitcoin and tell me as soon as it rises 1% from its price now | `get_price_history` → `calculate` → `watch_price` | 4 | Watching for the level 1% above the current price |

## Run it
1. `chrome://extensions` → Developer mode → **Load unpacked** → `extension/`
2. Click the WhyMove icon and paste a [Gemini key](https://aistudio.google.com/apikey).
3. Click an example. **Save log** downloads every iteration: the messages sent, the LLM response, tool calls and results.

## Tests
```
node tests/tools.test.mjs live    # tools and loop, plus the real price and news services
node tests/chrome.mjs             # real Chrome, scripted stand-in for Gemini
node tests/chrome.mjs real        # real Gemini: put GEMINI_API_KEY=... in .env (git-ignored)
```

## Limits
- News near a move is a likely cause, not proof. Not investment advice.
- Prices come from Yahoo Finance's public chart data and news from Google News RSS (personal, non-commercial use). Neither needs a key, and either could change or be rate-limited.
- Price watches run only while Chrome is open.

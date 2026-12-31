# WhyMove: an agent with its own MCP server and a live Prefab dashboard

Ask one question:

> Find out why Tesla stock moved in the last month, save the findings in a case file, and show them to me on a dashboard.

The agent (a Chrome side panel, built in [Session 3](../S03-whymove-agent)) looks up prices and news, saves a case file on your computer, and opens an interactive dashboard inside the plugin. All of that goes through the MCP server in [`server/`](server).

![The dashboard in the plugin](logs/1-all-three-tools.png)

## The tools

| Kind | Tool | What it does | Who may use it |
|---|---|---|---|
| Internet | `get_price_history` | Daily prices and the biggest moves (Yahoo Finance) | everyone |
| Internet | `search_news` | Headlines between two dates, each with an id (Google News) | everyone |
| File: create | `create_case` | Saves an investigation as `data/case_<id>.json` | editor key |
| File: read | `read_case`, `list_cases` | Reads the case files | everyone |
| File: update | `update_case` | Replaces the title, summary or events | editor key **and your approval** |
| File: update | `add_note` | Adds a note, never replaces anything | editor key |
| File: delete | `delete_case` | Deletes a case file | editor key **and your approval** |
| UI (Prefab) | `show_dashboard` | One case, or the board of all cases | everyone |

The plugin adds three browser tools from Session 3: `calculate`, `read_open_page` and `watch_price`.

## What the dashboard does

Built with [Prefab](https://prefab.prefect.io) and drawn in the plugin as an MCP App.

- Charts show the price since the first day, and each daily change. Days the case explains are blue; the rest are grey.
- Filter the explained moves by size and direction. Headlines open in a tab.
- **Gaps** lists big days that still have no cause. "Ask the agent" puts the question in the ask box, and you decide whether to send it.
- **Notes** saves to the case file through `add_note`. **Delete case** goes through the same approval as the agent.
- Without a case id it shows a board of all cases, and each opens in place.

## Safety

**Permission.** The server makes two keys. With the read-only key, every tool that changes something is refused by the server, not just hidden.

**Approval.** Before a case is changed or deleted, the server stops and the plugin asks *you*. The model never sees the question and cannot answer it. An approval works once, for exactly the action shown, for three minutes, and not if the case changed in the meantime.

**Errors.** Every failure says what happened and what to do next. For example: `No price data for "TATASONS.NS". What to do next: use a Yahoo Finance ticker, not a company name...`

**No invented evidence.** The model only sends a date, a cause and news ids. The server fills in the prices and headlines itself, and refuses ids that `search_news` never returned.

**Untrusted text.** Headlines are data. They cannot become dashboard code or templates, and the dashboard runs in a sandboxed frame with no network and no access to your keys.

## Run it

You need Windows, Chrome 120+, Python 3.12+ and a free [Gemini key](https://aistudio.google.com/apikey).

1. Double-click `start.bat`. The first start installs the packages into this folder. The window then shows two keys.
2. Open `chrome://extensions`, turn on Developer mode, choose **Load unpacked** and pick the `extension` folder.
3. Click the WhyMove icon, open **Settings**, and paste the Gemini key and the editor key.

On macOS or Linux (not tested), replace step 1 with:

```
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt && .venv/bin/python -m server.main
```

## Logs of real runs

Each log shows every query with the whole conversation it carried, the model's reply, the tool call and the result.

| Log | Tools the agent used | What it shows |
|---|---|---|
| [1-all-three-tools](logs/1-all-three-tools.md) | `get_price_history`, `search_news`, `create_case`, `show_dashboard` | One prompt that needs all three kinds |
| [2-failure](logs/2-failure.md) | `get_price_history`, `search_news` | A company that is not listed: the error leads to an honest answer |
| [3-approval-refused](logs/3-approval-refused.md) | `list_cases`, `delete_case` | You say no, nothing is deleted ([the question](logs/3-approval-refused-question.png)) |
| [4-read-only-refused](logs/4-read-only-refused.md) | `list_cases`, `add_note` | The read-only key is refused |
| [5-approval-given](logs/5-approval-given.md) | `list_cases`, `update_case`, `show_dashboard` | You approve a rename |

## Tests

None of these use an LLM.

| Test | Output | Covers |
|---|---|---|
| `.venv\Scripts\python -m pytest -v` | [35 passed](logs/tests-contract.txt) | The server over real HTTP, with faked web services: permissions, approvals (forged, reused, expired, borrowed), errors, invented evidence, path tricks, damaged files, full disk, deleted folder, simultaneous edits |
| `node tests/agent.test.mjs` | [passed](logs/tests-agent.txt) | The agent loop, browser tools and MCP client |
| `node tests/chrome.mjs` | [passed](logs/tests-chrome.txt) | The whole product in a real Chrome, with a scripted stand-in for Gemini and live prices and news |

`node tests/examples.mjs` runs the examples above with the real Gemini and rewrites their logs. It needs `GEMINI_API_KEY` in a `.env` file, which is never committed.

## Limits

- A headline near a move is a likely cause, not proof. This is not investment advice.
- Prices and news come from free public feeds, which can be late or briefly unavailable.
- The server listens only on your own computer.

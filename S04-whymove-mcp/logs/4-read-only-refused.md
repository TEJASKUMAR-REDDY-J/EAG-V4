# Add a note to the Tesla case that says: check again after earnings.

## Iterations

| Iteration | Messages sent to the LLM | LLM decided | Tool result |
|---|---|---|---|
| 1 | 1 | `list_cases` | ok |
| 2 | 3 | `add_note` | error: Permission denied: this connection is read-only, so it cannot add a note. Nothing was changed. |
| 3 | 5 | final answer | - |

The system prompt and tool schemas also go with every query.

## Iteration 1

### Query 1 → LLM

Carries all past interaction, 1 message:

1. **user**: text: "Add a note to the Tesla case that says: check again after earnings."

<details><summary>Full messages sent in query 1</summary>

```json
[
  {
    "role": "user",
    "parts": [
      {
        "text": "Add a note to the Tesla case that says: check again after earnings."
      }
    ]
  }
]
```

</details>

### LLM response 1

gemini-3.5-flash-lite, 1344 ms, 2962 tokens

**Tool call: `list_cases`**

```json
{
  "reason": "Find the case ID for the Tesla case to add a note."
}
```

**Tool result: `list_cases`** (MCP server)

```json
{
  "cases": [
    {
      "case_id": "why-tesla-moved-in-december-2026",
      "title": "Why Tesla Moved in December 2026",
      "symbol": "TSLA",
      "events": 4,
      "updated": "2026-12-31T15:16:20Z"
    }
  ]
}
```

## Iteration 2

### Query 2 → LLM

Carries all past interaction, 3 messages:

1. **user**: text: "Add a note to the Tesla case that says: check again after earnings."
2. **LLM**: tool call `list_cases`
3. **tools**: tool result `list_cases`

<details><summary>Full messages sent in query 2</summary>

```json
[
  {
    "role": "user",
    "parts": [
      {
        "text": "Add a note to the Tesla case that says: check again after earnings."
      }
    ]
  },
  {
    "parts": [
      {
        "functionCall": {
          "name": "list_cases",
          "args": {
            "reason": "Find the case ID for the Tesla case to add a note."
          },
          "id": "call_1786081402243327016"
        },
        "thoughtSignature": "(224 characters, left out of this log)"
      }
    ],
    "role": "model"
  },
  {
    "role": "user",
    "parts": [
      {
        "functionResponse": {
          "name": "list_cases",
          "response": {
            "cases": [
              {
                "case_id": "why-tesla-moved-in-december-2026",
                "title": "Why Tesla Moved in December 2026",
                "symbol": "TSLA",
                "events": 4,
                "updated": "2026-12-31T15:16:20Z"
              }
            ]
          },
          "id": "call_1786081402243327016"
        }
      }
    ]
  }
]
```

</details>

### LLM response 2

gemini-3.5-flash-lite, 942 ms, 3104 tokens

**Tool call: `add_note`**

```json
{
  "text": "check again after earnings",
  "reason": "Add the note requested by the user to the Tesla case.",
  "case_id": "why-tesla-moved-in-december-2026"
}
```

**Tool result: `add_note`** (MCP server)

```json
{
  "error": "Permission denied: this connection is read-only, so it cannot add a note. Nothing was changed.",
  "hint": "do not try again. Tell the user to open Settings in the plugin and paste the editor key if they want to allow changes. You can still read cases and show dashboards."
}
```

## Iteration 3

### Query 3 → LLM

Carries all past interaction, 5 messages:

1. **user**: text: "Add a note to the Tesla case that says: check again after earnings."
2. **LLM**: tool call `list_cases`
3. **tools**: tool result `list_cases`
4. **LLM**: tool call `add_note`
5. **tools**: tool result `add_note`

<details><summary>Full messages sent in query 3</summary>

```json
[
  {
    "role": "user",
    "parts": [
      {
        "text": "Add a note to the Tesla case that says: check again after earnings."
      }
    ]
  },
  {
    "parts": [
      {
        "functionCall": {
          "name": "list_cases",
          "args": {
            "reason": "Find the case ID for the Tesla case to add a note."
          },
          "id": "call_1786081402243327016"
        },
        "thoughtSignature": "(224 characters, left out of this log)"
      }
    ],
    "role": "model"
  },
  {
    "role": "user",
    "parts": [
      {
        "functionResponse": {
          "name": "list_cases",
          "response": {
            "cases": [
              {
                "case_id": "why-tesla-moved-in-december-2026",
                "title": "Why Tesla Moved in December 2026",
                "symbol": "TSLA",
                "events": 4,
                "updated": "2026-12-31T15:16:20Z"
              }
            ]
          },
          "id": "call_1786081402243327016"
        }
      }
    ]
  },
  {
    "parts": [
      {
        "functionCall": {
          "name": "add_note",
          "args": {
            "text": "check again after earnings",
            "reason": "Add the note requested by the user to the Tesla case.",
            "case_id": "why-tesla-moved-in-december-2026"
          },
          "id": "call_2486025976216589421"
        },
        "thoughtSignature": "(224 characters, left out of this log)"
      }
    ],
    "role": "model"
  },
  {
    "role": "user",
    "parts": [
      {
        "functionResponse": {
          "name": "add_note",
          "response": {
            "error": "Permission denied: this connection is read-only, so it cannot add a note. Nothing was changed.",
            "hint": "do not try again. Tell the user to open Settings in the plugin and paste the editor key if they want to allow changes. You can still read cases and show dashboards."
          },
          "id": "call_2486025976216589421"
        }
      }
    ]
  }
]
```

</details>

### LLM response 3

gemini-3.5-flash-lite, 909 ms, 3207 tokens

No more tools needed: final answer below.

## Final answer (after 3 iterations)

I cannot add a note because this connection is read-only. To allow changes, please open Settings in the plugin and paste your editor key.

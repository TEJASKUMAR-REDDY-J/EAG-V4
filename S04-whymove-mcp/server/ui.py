"""The Prefab UI. All saved text goes into `state` and is shown by reference, so text such as "{{ 1+1 }}" in a headline is never run as a template."""
from prefab_ui.actions import OpenLink, SetState, ShowToast
from prefab_ui.actions.mcp import CallTool, SendMessage
from prefab_ui.app import PrefabApp
from prefab_ui.components import (
    Alert, AlertDescription, AlertTitle, Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Column, Grid,
    Heading, Input, Metric, Muted, Ring, Row, Select, SelectOption, Slider, Slot, Tab, Tabs, Text,
)
from prefab_ui.components.charts import BarChart, ChartSeries, LineChart, Sparkline
from prefab_ui.components.control_flow import Else, ForEach, If
from prefab_ui.rx import Rx

from .store import Case

GREEN, RED, GREY, BLUE = "#16a34a", "#dc2626", "#94a3b8", "#2563eb"


def pct(x: float | None) -> str:
    return "n/a" if x is None else f"{x:+.2f}%"


def money(x: float, currency: str) -> str:
    return f"{x:,.2f} {currency}".strip() if x >= 1 else f"{x:.6g} {currency}".strip()


def notes_view(c: Case) -> list[dict]:
    return [{"at": n.at[:16].replace("T", " ") + " UTC", "text": n.text} for n in reversed(c.notes)]


def unexplained(c: Case) -> list[dict]:
    """Days without a cause that moved at least as much as a big day for this stock (its 3 largest gaps, over 2%)."""
    done = {e.date for e in c.events}
    rows = [r.model_dump() for r in c.prices if r.change_pct is not None and r.date not in done and abs(r.change_pct) >= 2]
    return sorted(rows, key=lambda r: -abs(r["change_pct"]))[:3]


def case_state(c: Case) -> dict:
    done = {e.date for e in c.events}
    moves = [r for r in c.prices if r.change_pct is not None]
    total = sum(abs(r.change_pct) for r in moves)
    first, last = c.prices[0], c.prices[-1]
    change = (last.close / first.close - 1) * 100
    top = max(moves, key=lambda r: abs(r.change_pct), default=None)
    return {
        "case_id": c.case_id, "title": c.title, "summary": c.summary,
        "sub": f"{c.name} ({c.symbol}) · {first.date} to {last.date}", "saved": f"Version {c.revision}, saved {c.updated[:16].replace('T', ' ')} UTC",
        "first": money(first.close, c.currency), "last": money(last.close, c.currency), "change": pct(change), "top": pct(top.change_pct) if top else "n/a", "top_day": top.date if top else "",
        "covered": round(100 * sum(abs(r.change_pct) for r in moves if r.date in done) / total) if total else 0,
        "line": [{"date": r.date[5:], "since": round((r.close / first.close - 1) * 100, 2)} for r in c.prices],
        "bars": [{"date": r.date[5:], ("explained" if r.date in done else "other"): r.change_pct} for r in moves],
        "events": [{
            "date": e.date, "move": pct(e.change_pct), "size": abs(e.change_pct or 0), "dir": "up" if (e.change_pct or 0) >= 0 else "down",
            "color": "success" if (e.change_pct or 0) >= 0 else "destructive", "close": money(e.close, c.currency), "cause": e.cause, "confidence": f"{e.confidence} confidence",
            "heads": [{"title": h.title, "from": f"{h.source}, {h.date}", "url": h.url} for h in e.headlines],
            "ask": f"Look deeper into why {c.name} ({c.symbol}) moved {pct(e.change_pct)} on {e.date}, and tell me if the saved cause in case {c.case_id} holds up.",
        } for e in c.events],
        "gaps": [{"date": r["date"], "move": pct(r["change_pct"]), "color": "success" if r["change_pct"] > 0 else "destructive",
                  "ask": f"Find out why {c.name} ({c.symbol}) moved {pct(r['change_pct'])} on {r['date']}, then add it to case {c.case_id}."} for r in unexplained(c)],
        "notes": notes_view(c), "note": "", "min_move": 0, "dir": "all", "deleted": False,
    }


def case_app(c: Case, editor: bool) -> PrefabApp:
    s = case_state(c)
    biggest = max([e["size"] for e in s["events"]] or [1])
    up = c.prices[-1].close >= c.prices[0].close
    lows, highs = min(r.close for r in c.prices), max(r.close for r in c.prices)
    with PrefabApp(title="WhyMove case", state=s, css_class="p-4 max-w-6xl mx-auto") as app:
        with If("deleted"):
            with Alert(variant="warning", icon="trash-2"):
                AlertTitle("This case was deleted")
                AlertDescription("Its file is gone. The dashboard above it is no longer saved anywhere.")
        with Else():
            with Column(gap=4):
                with Column(gap=1):
                    Heading("{{ title }}", level=2)
                    Muted("{{ sub }}")
                Text("{{ summary }}")
                with Grid(min_column_width="9rem", gap=3):
                    with Card(css_class="p-4"):
                        Metric(label="Last close", value="{{ last }}")
                    with Card(css_class="p-4"):
                        Metric(label="Change over the period", value="{{ change }}", trend="up" if up else "down", trend_sentiment="positive" if up else "negative")
                    with Card(css_class="p-4"):
                        Metric(label="Biggest day", value="{{ top }}", description="{{ top_day }}")
                    with Card(css_class="p-4"):
                        with Row(gap=3, align="center"):
                            Ring(value="{{ covered }}", label="{{ covered }}%", size="sm", variant="info", aria_label="Share of all movement that is explained")
                            Muted("of all daily movement falls on explained days")
                with Grid(min_column_width="20rem", gap=3):
                    with Card():
                        with CardHeader():
                            CardTitle("Change since the first day, %")
                            CardDescription("From {{ first }} to {{ last }}.")
                        with CardContent():
                            LineChart(data=s["line"], series=[ChartSeries(data_key="since", label="Since the first day, %", color=BLUE)], x_axis="date", height=230, show_legend=False, show_dots=len(s["line"]) <= 45, animate=False, aria_label=f"Price change since the first day. The price ranged from {lows} to {highs}.")
                    with Card():
                        with CardHeader():
                            CardTitle("Daily change, %")
                            CardDescription("Blue days have a cause in this case. Grey days do not.")
                        with CardContent():
                            BarChart(data=s["bars"], series=[ChartSeries(data_key="explained", label="Explained", color=BLUE), ChartSeries(data_key="other", label="No cause yet", color=GREY)], x_axis="date", height=230, stacked=True, bar_radius=2, animate=False, aria_label="Daily change in percent")
                with Tabs(value="moves"):
                    with Tab("Explained moves", value="moves"):
                        with Column(gap=3, css_class="pt-2"):
                            with Row(gap=4, align="center", css_class="flex-wrap"):
                                with Select(name="dir", value="all", size="sm", css_class="w-40", aria_label="Direction"):
                                    SelectOption("Up and down", value="all")
                                    SelectOption("Only up", value="up")
                                    SelectOption("Only down", value="down")
                                with Row(gap=3, align="center", css_class="min-w-56 flex-1"):
                                    Slider(name="min_move", min=0, max=round(biggest + 0.05, 1), step=0.1, value=0, aria_label="Smallest move to show")
                                    Muted("over {{ min_move }}%", css_class="whitespace-nowrap")
                            with Grid(min_column_width="17rem", gap=3):
                                with ForEach("events") as e:
                                    with If((e["size"] >= Rx("min_move")) & ((Rx("dir") == "all") | (Rx("dir") == e["dir"]))):
                                        with Card():
                                            with CardHeader():
                                                with Row(gap=2, align="center", justify="between"):
                                                    CardTitle(e['date'])
                                                    Badge(e['move'], variant=e['color'])
                                                CardDescription(e['cause'])
                                            with CardContent():
                                                with Column(gap=2):
                                                    with Row(gap=2, align="center"):
                                                        Badge(e['confidence'], variant="outline")
                                                        Muted(f"closed at {e['close']}")
                                                    with ForEach(e['heads']) as h:
                                                        with Column(gap=0):
                                                            Button(h['title'], variant="link", size="sm", css_class="h-auto p-0 justify-start text-left whitespace-normal", on_click=OpenLink(h['url']))
                                                            Muted(h['from'], css_class="text-xs")
                                                    Button("Ask the agent to dig deeper", icon="search", variant="outline", size="sm", on_click=SendMessage(e['ask']))
                    with Tab("Gaps", value="gaps"):
                        with Column(gap=2, css_class="pt-2"):
                            with If("gaps.length > 0"):
                                Muted("Big days this case does not explain yet.")
                                with ForEach("gaps") as g:
                                    with Card(css_class="p-3"):
                                        with Row(gap=3, align="center", justify="between", css_class="flex-wrap"):
                                            with Row(gap=2, align="center"):
                                                Text(g['date'], bold=True)
                                                Badge(g['move'], variant=g['color'])
                                            Button("Ask the agent", icon="search", variant="outline", size="sm", on_click=SendMessage(g['ask']))
                            with Else():
                                Muted("Every day that moved 2% or more has a cause.")
                    with Tab("Notes", value="notes"):
                        with Column(gap=3, css_class="pt-2"):
                            if editor:
                                with Row(gap=2):
                                    Input(name="note", placeholder="Add a note", max_length=500, aria_label="New note")
                                    Button("Save note", disabled="{{ !note }}", on_click=CallTool("add_note", arguments={"case_id": c.case_id, "text": "{{ note }}"}, on_success=[SetState("notes", "{{ $result.notes }}"), SetState("note", ""), ShowToast("Note saved", variant="success")], on_error=ShowToast("{{ $error }}", variant="error")))
                            with If("notes.length == 0"):
                                Muted("No notes yet.")
                            with ForEach("notes") as n:
                                with Card(css_class="p-3"):
                                    Text(n['text'])
                                    Muted(n['at'], css_class="text-xs")
                with Row(gap=3, align="center", justify="between", css_class="flex-wrap"):
                    Muted("{{ saved }}. A headline near a move is a likely cause, not proof.", css_class="text-xs")
                    if editor:
                        Button("Delete case", icon="trash-2", variant="ghost", size="sm", on_click=CallTool("delete_case", arguments={"case_id": c.case_id}, on_success=[SetState("deleted", True), ShowToast("Case deleted", variant="success")], on_error=ShowToast("{{ $error }}", variant="error")))
                    else:
                        Badge("Read-only", variant="secondary")
    return app


def board_app(cases: list[Case], damaged: int = 0) -> PrefabApp:
    cards = [{"case_id": c.case_id, "title": c.title, "sub": f"{c.symbol} · {len(c.events)} explained moves · {c.updated[:10]}", "change": pct((c.prices[-1].close / c.prices[0].close - 1) * 100),
              "color": "success" if c.prices[-1].close >= c.prices[0].close else "destructive", "line": [r.close for r in c.prices]} for c in sorted(cases, key=lambda c: c.updated, reverse=True)]
    # A Slot shows only a component tree, so the opened case's state is copied next to it.
    keys = case_state(cases[0]) if cases else {}
    open_case = [*(SetState(k, f"{{{{ $result.state.{k} }}}}") for k in keys), SetState("opened", "{{ $result.view }}")]
    with PrefabApp(title="WhyMove cases", state={"cards": cards, "opened": None}, css_class="p-4 max-w-6xl mx-auto") as app:
        with If("opened"):
            Button("All cases", icon="arrow-left", variant="ghost", size="sm", on_click=SetState("opened", None))
            Slot("opened")
        with Else():
            with Column(gap=4):
                Heading("Saved cases", level=2)
                if damaged:
                    with Alert(variant="warning", icon="triangle-alert"):
                        AlertTitle(f"{damaged} damaged case file{'s' if damaged > 1 else ''} not shown")
                        AlertDescription("Ask the agent to list the cases to see which.")
                with If("cards.length == 0"):
                    Muted("No cases yet. Ask the agent why a price moved, and to save what it finds.")
                with Grid(min_column_width="16rem", gap=3):
                    with ForEach("cards") as k:
                        with Card():
                            with CardHeader():
                                with Row(gap=2, justify="between", align="center"):
                                    CardTitle(k['title'])
                                    Badge(k['change'], variant=k['color'])
                                CardDescription(k['sub'])
                            with CardContent():
                                with Column(gap=2):
                                    Sparkline(data=k['line'], height=48, variant=k['color'], fill=True)
                                    Button("Open case", variant="outline", size="sm", on_click=CallTool("show_dashboard", arguments={"case_id": k['case_id']}, on_success=open_case, on_error=ShowToast("{{ $error }}", variant="error")))
    return app

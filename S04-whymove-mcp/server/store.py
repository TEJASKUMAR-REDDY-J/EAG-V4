"""Local file side: one JSON file per case. Every write is atomic, validated and locked."""
import json
import os
import re
import threading
import time
import unicodedata
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from .market import Problem

LOCK = threading.RLock()
MAX_CASES, MAX_NOTES, MAX_FILE = 200, 100, 2_000_000


def now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def clean(text: str, one_line: bool = True) -> str:
    """Drop control and direction-changing characters, so saved text cannot disguise itself on screen or in an approval."""
    text = "".join(c for c in text if c in "\n\t" or unicodedata.category(c) not in ("Cc", "Cf", "Cs") or c in "\u200c\u200d")
    return re.sub(r"\s+", " ", text).strip() if one_line else text.strip()


class Row(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)
    date: str
    close: float
    change_pct: float | None


class Headline(BaseModel):
    id: str
    date: str
    title: str
    source: str
    url: str = Field(pattern=r"^https?://")


class Event(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)
    date: str
    change_pct: float | None
    close: float
    cause: str
    confidence: Literal["low", "medium", "high"]
    headlines: list[Headline]


class Note(BaseModel):
    at: str
    text: str


class Case(BaseModel):
    case_id: str
    title: str
    symbol: str
    name: str
    currency: str
    summary: str
    created: str
    updated: str
    revision: int
    days: int
    prices: list[Row] = Field(min_length=1)
    events: list[Event]
    notes: list[Note] = []


class Store:
    def __init__(self, folder: Path):
        self.dir = Path(folder)
        self.dir.mkdir(parents=True, exist_ok=True)
        self.news_file = self.dir / "news_seen.json"

    # The id is checked against a strict pattern before it touches a path, so "../" can never reach the disk.
    def path(self, case_id: str) -> Path:
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,59}", case_id):
            raise Problem(f'"{case_id[:60]}" is not a case id.', "call list_cases and copy a case_id from the result. Ids use only a-z, 0-9 and dashes.")
        return self.dir / f"case_{case_id}.json"

    def ids(self) -> list[str]:
        return sorted(p.stem[5:] for p in self.dir.glob("case_*.json"))

    def _write(self, path: Path, text: str) -> None:
        tmp = path.with_suffix(".tmp")
        try:
            self.dir.mkdir(parents=True, exist_ok=True)  # it may have been deleted while the server was running
            with open(tmp, "w", encoding="utf-8") as f:
                f.write(text)
                f.flush()
                os.fsync(f.fileno())
            for attempt in range(5):  # Windows refuses the swap while another program has the file open
                try:
                    os.replace(tmp, path)
                    return
                except PermissionError:
                    if attempt == 4:
                        raise
                    time.sleep(0.1)
        except OSError as e:
            tmp.unlink(missing_ok=True)
            raise Problem(f"The file could not be saved ({e.strerror or 'disk error'}). The old version is unchanged.", "tell the user to check free disk space, or close any program that has the file open, then try again.")

    def exists(self, case_id: str) -> None:
        if not self.path(case_id).exists():
            known = self.ids()
            raise Problem(f'There is no case "{case_id}".', f"use one of these ids: {', '.join(known[:20])}." if known else "no cases are saved yet, so create one with create_case.")

    def read(self, case_id: str) -> Case:
        with LOCK:
            self.exists(case_id)
            path = self.path(case_id)
            try:
                if path.stat().st_size > MAX_FILE:
                    raise ValueError
                case = Case.model_validate_json(path.read_text(encoding="utf-8"))
                if case.case_id != case_id:
                    raise ValueError
                return case
            except (ValueError, ValidationError, UnicodeDecodeError):
                raise Problem(f'The file of case "{case_id}" is damaged and cannot be read.', f"tell the user. They can repair {path.name} by hand, or approve delete_case so it can be created again.")
            except OSError as e:
                raise Problem(f'The file of case "{case_id}" could not be opened ({e.strerror}).', "ask the user to close any program that has it open, then try again.")

    def create(self, case: Case) -> Case:
        """Save a new case. A different title that shortens to the same id gets -2, -3...; the same title is refused."""
        with LOCK:
            base, n, taken = case.case_id, 1, False
            while self.path(case.case_id).exists() and not taken:
                try:
                    taken = self.read(case.case_id).title == case.title
                except Problem:
                    pass  # damaged: leave that file alone and take the next id
                if not taken:
                    n += 1
                    case = case.model_copy(update={"case_id": f"{base[:55]}-{n}"})
            if taken:
                raise Problem(f'A case called "{case.case_id}" already exists. Nothing was overwritten.', "call read_case to see it, then either change it with update_case or create this one with a different title.")
            if len(self.ids()) >= MAX_CASES:
                raise Problem(f"The archive is full ({MAX_CASES} cases).", "ask the user which old case to delete first.")
            self._write(self.path(case.case_id), case.model_dump_json(indent=2))
            return case

    def save(self, case: Case, expected: int) -> Case:
        with LOCK:
            if self.read(case.case_id).revision != expected:
                raise Problem(f'Case "{case.case_id}" was changed by someone else meanwhile. Your change was not saved.', "call read_case to get the latest version, then make the change again.")
            case = case.model_copy(update={"revision": expected + 1, "updated": now()})
            self._write(self.path(case.case_id), case.model_dump_json(indent=2))
            return case

    def delete(self, case_id: str) -> None:
        with LOCK:
            self.exists(case_id)
            try:
                self.path(case_id).unlink()
            except OSError as e:
                raise Problem(f'Case "{case_id}" could not be deleted ({e.strerror}).', "ask the user to close any program that has the file open, then try again.")

    # Every headline search_news returned. Cases may only cite these, so a headline cannot be invented.
    def news_seen(self) -> dict[str, dict]:
        try:
            data = json.loads(self.news_file.read_text(encoding="utf-8"))
            return data if isinstance(data, dict) else {}
        except (OSError, ValueError):
            return {}

    def remember_news(self, articles: list[dict]) -> None:
        with LOCK:
            seen = self.news_seen()
            for a in articles:
                seen.pop(a["id"], None)
                seen[a["id"]] = a
            self._write(self.news_file, json.dumps(dict(list(seen.items())[-2000:]), ensure_ascii=False))

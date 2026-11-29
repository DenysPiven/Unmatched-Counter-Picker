#!/usr/bin/env python3
"""Fetch UMLeague tier list (Bradley-Terry edge) and merge into data/heroes.csv.

Tabletop League shows a table: fighter · edge vs the field (+pp over 50%) ·
"<T> tier · likely … · N games". We store bt_pct = 50 + edge.
"""

import csv
import html as html_lib
import re
import subprocess
from pathlib import Path

TIER_PAGE = "https://www.tabletopleague.com/games/unmatched/stats/characters"
ROOT = Path(__file__).resolve().parents[1]
HEROES_PATH = ROOT / "data" / "heroes.csv"
MIN_BT_GAMES = 10

HERO_FIELDS = [
    "slug",
    "name",
    "win_pct",
    "plays",
    "rating_pct",
    "tier",
    "bt_pct",
    "bt_games",
]

TIER_ROW = re.compile(
    r'characters/([a-z0-9-]+)">([^<]+)</a></td>'
    r"<td[^>]*>([+\-−]?[\d.]+)</td>"
    r"<td[^>]*>([A-Z]) tier · likely [^·]*· ([\d,]+) games</td>"
)


def fetch(url: str) -> str:
    r = subprocess.run(
        ["curl", "-sL", url],
        capture_output=True,
        text=True,
        timeout=90,
        check=True,
    )
    return r.stdout


def parse_tier_list(html: str) -> dict[str, dict[str, float | int | str]]:
    """slug → {name, tier, bt_pct, bt_games, edge}."""
    data: dict[str, dict[str, float | int | str]] = {}
    for slug, name, edge, tier, games in TIER_ROW.findall(html):
        if "-alt-10" in slug or slug in data:
            continue
        games_i = int(games.replace(",", ""))
        if games_i < MIN_BT_GAMES:
            continue
        edge_f = float(edge.replace("−", "-"))
        data[slug] = {
            "name": html_lib.unescape(name).strip(),
            "tier": tier,
            "edge": edge_f,
            "bt_pct": round(50 + edge_f, 1),
            "bt_games": games_i,
        }
    return data


def roster_slugs(html: str) -> list[str]:
    """Every fighter slug linked from the characters page."""
    slugs = set(re.findall(r"/stats/characters/([a-z0-9-]+)", html))
    return sorted(s for s in slugs if "-alt-10" not in s)


def write_heroes_csv(
    path: Path,
    names: dict[str, str],
    overall: dict[str, tuple[int, float, float | None]],
    tier: dict[str, dict[str, float | int | str]],
    slugs: list[str],
) -> None:
    with path.open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(HERO_FIELDS)
        for slug in slugs:
            plays, win_pct, rating = overall.get(slug, (0, 0.0, None))
            t = tier.get(slug, {})
            w.writerow(
                [
                    slug,
                    names.get(slug, slug.replace("-", " ").title()),
                    round(win_pct, 1) if plays else "",
                    plays if plays else "",
                    round(rating, 1) if rating is not None else "",
                    t.get("tier", ""),
                    t.get("bt_pct", ""),
                    t.get("bt_games", ""),
                ]
            )


def merge_tier_into_heroes(path: Path, tier: dict[str, dict]) -> int:
    """Update tier columns in an existing heroes.csv."""
    rows = list(csv.DictReader(path.open(encoding="utf-8")))
    updated = 0
    for row in rows:
        t = tier.get(row["slug"])
        if not t:
            continue
        row["tier"] = t["tier"]
        row["bt_pct"] = t["bt_pct"]
        row["bt_games"] = t["bt_games"]
        row["rating_pct"] = t["bt_pct"]
        updated += 1
    with path.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=HERO_FIELDS, extrasaction="ignore")
        w.writeheader()
        w.writerows(rows)
    return updated


def fetch_tier_list() -> int:
    tier = parse_tier_list(fetch(TIER_PAGE))
    if not HEROES_PATH.is_file():
        raise SystemExit("data/heroes.csv missing — run fetch-matchups.py first")
    n = merge_tier_into_heroes(HEROES_PATH, tier)
    print(f"Updated tier columns in {HEROES_PATH} ({n} fighters)")
    return n


if __name__ == "__main__":
    fetch_tier_list()

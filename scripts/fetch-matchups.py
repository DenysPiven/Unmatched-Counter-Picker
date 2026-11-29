#!/usr/bin/env python3
"""Download UMLeague matchup stats from Tabletop League into data/*.csv.

Each fighter page lists every opponent with a raw W-L record
(Tabletop League's current window: last 365 days). We store the real
record only — the site's "est." smoothed % is ignored.
"""

import html as html_lib
import importlib.util
import re
import subprocess
import sys
import time
from datetime import date
from pathlib import Path

BASE = "https://www.tabletopleague.com/games/unmatched/stats/characters"
ROOT = Path(__file__).resolve().parents[1]

_spec = importlib.util.spec_from_file_location(
    "fetch_tier_list", ROOT / "scripts" / "fetch-tier-list.py"
)
tier_mod = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(tier_mod)

ROW_RE = re.compile(
    r'<a [^>]*data-testid="fighter-matchup-row"[^>]*'
    r'href="/games/unmatched/stats/characters/([a-z0-9-]+)"[^>]*>(.*?)</a>',
    re.S,
)
RECORD_RE = re.compile(r"\|(\d+)-(\d+)\|")
MAP_TILE_RE = re.compile(
    r'data-testid="fighter-map-tile"><span[^>]*title="([^"]+)"(.*?)'
    r'(?=data-testid="fighter-map-tile"|</ul>|</section>)',
    re.S,
)
TITLE_RE = re.compile(r"<title>([^<]+?)(?:\s+[—–|-]\s|<)")


def fetch(url: str) -> str:
    for attempt in range(4):
        try:
            r = subprocess.run(
                ["curl", "-sfL", url],
                capture_output=True,
                text=True,
                timeout=90,
                check=True,
            )
            return r.stdout
        except subprocess.CalledProcessError:
            time.sleep(2 ** attempt)
    raise RuntimeError(f"failed to fetch {url}")


def parse_matchups(page: str) -> dict[str, tuple[int, int]]:
    """opponent slug → (wins, losses)."""
    out: dict[str, tuple[int, int]] = {}
    for slug, inner in ROW_RE.findall(page):
        if slug in out or "-alt-10" in slug:
            continue
        text = html_lib.unescape(re.sub(r"<[^>]+>", "|", inner))
        m = RECORD_RE.search(text)
        if m:
            out[slug] = (int(m.group(1)), int(m.group(2)))
    return out


def parse_maps(page: str) -> dict[str, tuple[int, int]]:
    """map name → (wins, losses) for this fighter."""
    out: dict[str, tuple[int, int]] = {}
    for name, inner in MAP_TILE_RE.findall(page):
        name = html_lib.unescape(name).strip()
        if name in out:
            continue
        text = html_lib.unescape(re.sub(r"<[^>]+>", "|", inner))
        m = RECORD_RE.search(re.sub(r"\|+", "|", text))
        if m:
            out[name] = (int(m.group(1)), int(m.group(2)))
    return out


def write_matrix(path: Path, data: dict[str, dict[str, float]], slugs: list[str]) -> None:
    import csv

    with path.open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow([""] + slugs)
        for hero in slugs:
            row = [hero]
            for opp in slugs:
                v = None if hero == opp else data.get(hero, {}).get(opp)
                row.append("" if v is None else v)
            w.writerow(row)


def main() -> None:
    index = fetch(BASE)
    tier = tier_mod.parse_tier_list(index)
    slugs = tier_mod.roster_slugs(index)
    print(f"Roster: {len(slugs)} fighters ({len(tier)} rated)")

    records: dict[str, dict[str, tuple[int, int]]] = {}
    map_records: dict[str, dict[str, tuple[int, int]]] = {}
    names: dict[str, str] = {s: t["name"] for s, t in tier.items()}

    for i, slug in enumerate(slugs):
        page = fetch(f"{BASE}/{slug}")
        records[slug] = parse_matchups(page)
        map_records[slug] = parse_maps(page)
        if slug not in names:
            m = TITLE_RE.search(page)
            names[slug] = (
                html_lib.unescape(m.group(1)).strip()
                if m
                else slug.replace("-", " ").title()
            )
        if (i + 1) % 10 == 0:
            print(f"  {i + 1}/{len(slugs)}")
        time.sleep(0.1)

    slug_set = set(slugs)
    win_pct: dict[str, dict[str, float]] = {}
    plays: dict[str, dict[str, int]] = {}
    overall: dict[str, tuple[int, float, float | None]] = {}

    for hero in slugs:
        win_pct[hero], plays[hero] = {}, {}
        for opp in slugs:
            if opp == hero:
                continue
            # Prefer hero's own page; fall back to mirror of opponent's page.
            rec = records[hero].get(opp)
            if rec is None and hero in records.get(opp, {}):
                l, w = records[opp][hero]
                rec = (w, l)
            if not rec or sum(rec) == 0:
                continue
            n = sum(rec)
            plays[hero][opp] = n
            win_pct[hero][opp] = round(rec[0] / n * 100, 1)

        w = sum(r[0] for o, r in records[hero].items() if o in slug_set)
        n = sum(sum(r) for o, r in records[hero].items() if o in slug_set)
        rating = tier.get(hero, {}).get("bt_pct")
        overall[hero] = (n, (w / n * 100) if n else 0.0, rating)

    data_dir = ROOT / "data"
    data_dir.mkdir(exist_ok=True)
    tier_mod.write_heroes_csv(data_dir / "heroes.csv", names, overall, tier, slugs)
    write_matrix(data_dir / "matchups.csv", win_pct, slugs)
    write_matrix(data_dir / "plays.csv", plays, slugs)

    import csv

    with (data_dir / "maps.csv").open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["hero", "map", "wins", "plays"])
        for hero in slugs:
            for name, (wins, losses) in sorted(map_records[hero].items()):
                if wins + losses:
                    w.writerow([hero, name, wins, wins + losses])

    (data_dir / "SOURCE.txt").write_text(
        "Source: Tabletop League / UMLeague\n"
        f"URL: {BASE}\n"
        f"Updated: {date.today().isoformat()}\n"
        "Window: last 365 days (Tabletop League default)\n"
        "heroes.csv — names, overall stats, Bradley-Terry tier (bt_pct = 50 + edge)\n"
        "matchups.csv — win % (row vs column)\n"
        "plays.csv — recorded games per matchup (for weighted stats)\n"
        "maps.csv — fighter W-L per map (hero, map, wins, plays)\n",
        encoding="utf-8",
    )
    roster_py = ROOT / "scripts" / "roster.py"
    body = "\n".join(
        "    " + " ".join(slugs[i : i + 10]) for i in range(0, len(slugs), 10)
    )
    roster_py.write_text(
        f'"""Official Tabletop League / UMLeague roster ({len(slugs)} fighters)."""\n\n'
        f'OFFICIAL_SLUGS = sorted(\n    """\n{body}\n    """.split()\n)\n',
        encoding="utf-8",
    )
    print(f"Wrote heroes.csv, matchups.csv, plays.csv ({len(slugs)}x{len(slugs)})")


if __name__ == "__main__":
    main()

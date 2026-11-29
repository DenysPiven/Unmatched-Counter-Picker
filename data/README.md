# Matchup tables (UMLeague)

| File | Description |
|------|-------------|
| `heroes.csv` | **78 fighters** — name, overall league stats, Bradley-Terry tier |
| `matchups.csv` | **78×78 matrix** — win % only where league games exist |
| `plays.csv` | **78×78 matrix** — game counts per matchup (weights recommendations) |
| `maps.csv` | Long format `hero,map,wins,plays` — fighter record per map (37 maps) |
| `SOURCE.txt` | Source and last update |

### `heroes.csv` columns

| Column | Description |
|--------|-------------|
| `slug` | Fighter id |
| `name` | Display name |
| `win_pct` | Overall league win % |
| `plays` | Total league games |
| `rating_pct` | UMLeague rating (= `bt_pct`) |
| `tier` | Bradley-Terry bucket (S, A, B, C, D) |
| `bt_pct` | 50 + UMLeague “edge vs the field” |
| `bt_games` | Games used for tier ranking |

Matrix layout (matchups / plays):

```csv
,achilles,medusa,bigfoot
achilles,,65.8,48.1
medusa,34.2,,66.0
```

Cell `medusa,bigfoot` = Medusa’s win % vs Bigfoot. Empty = no recorded games.

## Recommendations

- **Matchups** — only pairs with recorded games in `plays.csv` (weighted by game count).
- **Likely opponent** — not a flat average over the whole team: stronger picks (BT/tier) count more, and during draft the engine also considers heroes they are likely to pick next from the remaining pool.
- **Early pool** — blends **Bradley-Terry** (`bt_pct`, `tier`) with **overall win %**. **D/F** tiers are never suggested for your picks; **S/A/B/C** get priority multipliers.
- **Vs known roster** — real matchup win % dominates; tier/overall are tie-breakers.
- **Bans** — ban their fighter that beats your likely main; self-ban your weakest vs their likely main; opponent-ban hints use the same weights.
- **Smoothing** — each matchup is shrunk toward a tier-based prior (`0.5 + strengthA − strengthB`) with 12 pseudo-games, so a 1–0 record no longer reads as 100%. Matchups with no games fall back to that prior.

`scripts/fill-matchups.py` only **mirrors** real data and removes win % without games.

Refresh from [Tabletop League](https://www.tabletopleague.com/games/unmatched/stats/characters):

```bash
python3 scripts/fetch-matchups.py
python3 scripts/fetch-tier-list.py   # tier columns only (~1s)
```

The scraper reads raw W-L records from each fighter page (last 365 days).

Alt 1.0 variants (`*-alt-10`) are omitted from the fetch. `fetch-matchups.py` also rewrites `scripts/roster.py` from the live fighter list, so new fighters are picked up automatically.

Excluded fighters are configured in the app under **Excluded**, not in these files.

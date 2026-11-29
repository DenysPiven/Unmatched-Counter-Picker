# Unmatched Counter Pick

Mobile-friendly draft helper for **Unmatched** tournaments: 4 picks each, ban phases, and counter-pick suggestions from **UMLeague** stats on [Tabletop League](https://www.tabletopleague.com/games/unmatched/stats/characters).

**Live app:** [denyspiven.github.io/Unmatched-Counter-Picker](https://denyspiven.github.io/Unmatched-Counter-Picker/)

## Run locally

```bash
cd /path/to/Unmatched-Counter-Picker
python3 -m http.server 8080
```

Open `http://<your-computer-ip>:8080` on the same Wi‑Fi network. Add to home screen in Safari for quick access.

## Usage

Mirror the real-life tournament flow step by step — tap your own choices, tap what the opponent does:

1. **Leader / follower** — tap the dice for a random leader (or set it manually).
2. **Draft** — 4 + 4 picks alternating, leader first. Grid: sort A–Z or by tier, search, Enter picks the first match.
3. **Bans** — each bans one opponent fighter, leader first.
4. **Secret self-ban** — both drop one of their own (record yours first, then theirs after the reveal). 2 left each.
5. **Leader's final ban** — bans one of the follower's last 2; the other one plays (minimax: assumes the follower then leaves you your worse fighter).
6. **Follower's final ban** — bans one of the leader's last 2; the other one plays.
7. **Map (optional)** — leader picks, follower may veto once, leader re-picks (final); or tap **Skip map pick**. Suggestions use per-fighter map stats; the full map list is collapsed.
8. **Turn order** — follower chooses who moves first.

Once both final fighters are known, a big **win-chance card** (colored % + bar) shows your odds — on the picked map if there is one.

**Undo** works on every step (top bar).

**Matchup** tab: just look up any pair — choose your fighter and the opponent's, then pick a map or skip it to see the win-chance card and every map ranked for that pair. **Excluded** tab: fighters and maps you don't have.

## Data

Stats live in CSV tables under `data/` (not JSON) — **78 fighters**, including Hellboy, Abe Sapien, Liz Sherman and Baba Yaga. Tabletop League now reports the **last 365 days**, so the data reflects the current meta. Update from UMLeague:

```bash
python3 scripts/fetch-matchups.py
```

## Excluded

**Excluded** tab: tap the **boxes** you own (Battle of Legends, Cobble & Fog, Marvel sets, Hellboy, …) to add or remove all their fighters and maps at once (`js/boxes.js`), then fine-tune single fighters / maps. Fighter **Defaults** = Sherlock, Elektra, Doctor Strange, Deadpool, Buffy, Angel, Spike, Willow.

Matchup data uses recorded league games (`matchups.csv` + `plays.csv`, per-map `maps.csv`), smoothed toward tier-based priors. Fighter names, overall stats, and **Bradley-Terry tiers** are in `data/heroes.csv`.


/** Steps 5–8: choosing the opponent's fighter, map pick / veto. */
import { scoreVsTeamWeighted, matchupPrior } from "./engine.js?v=dev";

/** Pseudo-games that shrink thin per-map samples toward the fighter's overall WR. */
export const MAP_PRIOR_GAMES = 30;

/** Smoothed win rate of `hero` vs `opp` (0–1), plus real games. */
export function headToHead(hero, opp, ctx) {
  const prior = (h, o) => matchupPrior(h, o, ctx.heroStats, ctx.tierList);
  const r = scoreVsTeamWeighted(hero, [opp], ctx.matchups, ctx.plays, null, prior);
  return { rate: r.rate ?? prior(hero, opp), games: r.games };
}

/**
 * Leader / follower choosing which fighter the *other* side plays.
 * Always returned from *your* point of view (`rate` = your est. win %).
 *  - Step 5, you lead: for each of their X, they then hand you your worst Y vs X.
 *  - Step 5, they lead: for each of your Y, you then pick their X that's best for you.
 *  - Step 6: the other final is known, so it's a straight head-to-head.
 */
export function chooseRecs(s, ctx) {
  const actor = s.step.actor;
  const myRem = s.team.me.filter((h) => !s.bans.me.includes(h));
  const oppRem = s.team.opp.filter((h) => !s.bans.opp.includes(h));
  const label = ctx.labelHero;
  const out = [];

  if (actor === "me") {
    for (const x of oppRem) {
      if (s.final.me) {
        const r = headToHead(s.final.me, x, ctx);
        out.push({
          hero: x,
          rate: r.rate,
          note: `your ${label(s.final.me)} vs ${label(x)}`,
          games: r.games,
        });
      } else {
        let worst = null;
        for (const y of myRem) {
          const r = headToHead(y, x, ctx);
          if (!worst || r.rate < worst.rate) worst = { ...r, y };
        }
        out.push({
          hero: x,
          rate: worst.rate,
          note: `they'll likely give you ${label(worst.y)}`,
          games: worst.games,
        });
      }
    }
    out.sort((a, b) => b.rate - a.rate);
  } else {
    for (const y of myRem) {
      if (s.final.opp) {
        const r = headToHead(y, s.final.opp, ctx);
        out.push({
          hero: y,
          rate: r.rate,
          note: `your ${label(y)} vs ${label(s.final.opp)}`,
          games: r.games,
        });
      } else {
        let best = null;
        for (const x of oppRem) {
          const r = headToHead(y, x, ctx);
          if (!best || r.rate > best.rate) best = { ...r, x };
        }
        out.push({
          hero: y,
          rate: best.rate,
          note: `then you give them ${label(best.x)}`,
          games: best.games,
        });
      }
    }
    out.sort((a, b) => a.rate - b.rate);
  }
  return out;
}

function heroOverall(hero, heroStats) {
  return heroStats?.[hero]?.winRate ?? 0.5;
}

/** Map edge for one fighter: smoothed map WR − overall WR. */
export function mapEdge(hero, map, ctx) {
  const ov = heroOverall(hero, ctx.heroStats);
  const rec = ctx.mapStats?.[hero]?.[map];
  if (!rec) return { edge: 0, games: 0, rate: null };
  const sm = (rec.wins + MAP_PRIOR_GAMES * ov) / (rec.plays + MAP_PRIOR_GAMES);
  return { edge: sm - ov, games: rec.plays, rate: rec.wins / rec.plays };
}

/** Your est. win % on every map, best-for-you first. */
export function mapRecs(s, maps, ctx) {
  const me = s.final.me;
  const opp = s.final.opp;
  const base = headToHead(me, opp, ctx).rate;
  const out = maps.map((m) => {
    const a = mapEdge(me, m, ctx);
    const b = mapEdge(opp, m, ctx);
    const rate = Math.min(0.95, Math.max(0.05, base + a.edge - b.edge));
    const bits = [];
    if (a.games) bits.push(`${ctx.labelHero(me)} ${Math.round(a.rate * 100)}% in ${a.games}`);
    if (b.games) bits.push(`${ctx.labelHero(opp)} ${Math.round(b.rate * 100)}% in ${b.games}`);
    return {
      map: m,
      rate,
      games: a.games + b.games,
      note: bits.length ? bits.join(" · ") : "no games on this map",
    };
  });
  out.sort((x, y) => y.rate - x.rate);
  return { base, list: out };
}

/**
 * Veto advice for the follower. A rational leader re-picks the map worst for
 * the follower, so veto only when the picked map is that worst map (or close).
 */
export function vetoAdvice(s, maps, ctx) {
  const picked = s.map;
  const { list } = mapRecs(s, maps, ctx);
  const pickedRec = list.find((r) => r.map === picked);
  const others = list.filter((r) => r.map !== picked);
  const actor = s.step.actor;
  if (!pickedRec || !others.length) return { pickedRec, fallback: null, veto: false };

  if (actor === "me") {
    // You are the follower: after a veto the leader re-picks your worst map.
    const fallback = others[others.length - 1];
    return { pickedRec, fallback, veto: pickedRec.rate < fallback.rate - 0.005 };
  }
  // They are the follower: after their veto you re-pick your best remaining map.
  const fallback = others[0];
  return { pickedRec, fallback, veto: fallback.rate < pickedRec.rate - 0.005 };
}

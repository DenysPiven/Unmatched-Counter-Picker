/**
 * Tournament flow (real-life rules):
 * 1. Random leader / follower
 * 2. 4 + 4 picks alternating, leader first
 * 3. Each bans one opponent fighter, leader first
 * 4. Secret self-ban (one each) → 2 fighters left per side
 * 5. Leader bans one of the follower's last 2 — the other one plays
 * 6. Follower bans one of the leader's last 2 — the other one plays
 * 7. Leader picks a map; follower may veto once; leader re-picks (final).
 *    Optional — the leader can skip the map pick entirely.
 * 8. Follower chooses turn order (who moves first)
 *
 * The whole match is a log of actions; state is replayed from it, so undo = pop.
 */

export const TEAM_SIZE = 4;

export function other(side) {
  return side === "me" ? "opp" : "me";
}

/** Ordered steps for this leader; the map re-pick appears only after a veto. */
export function buildSteps(leader, log = []) {
  const L = leader;
  const F = other(leader);
  const steps = [];
  for (let i = 0; i < TEAM_SIZE * 2; i++) {
    steps.push({ kind: "pick", actor: i % 2 === 0 ? L : F, n: i + 1 });
  }
  steps.push({ kind: "ban", actor: L });
  steps.push({ kind: "ban", actor: F });
  steps.push({ kind: "self-ban", actor: "me" });
  steps.push({ kind: "self-ban", actor: "opp" });
  steps.push({ kind: "choose", actor: L });
  steps.push({ kind: "choose", actor: F });
  steps.push({ kind: "map", actor: L });
  // Map pick is optional: "skip" drops the veto and re-pick steps.
  if (log[steps.length - 1] !== "skip") {
    steps.push({ kind: "veto", actor: F });
    const vetoIdx = steps.length - 1;
    if (log[vetoIdx] === "veto") {
      steps.push({ kind: "map", actor: L, repick: true });
    }
  }
  steps.push({ kind: "position", actor: F });
  return steps;
}

/** Replays the log into a match state. */
export function deriveState(leader, log = []) {
  const s = {
    leader,
    follower: other(leader),
    team: { me: [], opp: [] },
    bans: { me: [], opp: [] },
    secret: { me: null, opp: null },
    final: { me: null, opp: null },
    map: null,
    vetoedMap: null,
    mapSkipped: false,
    first: null,
  };
  const steps = buildSteps(leader, log);

  log.forEach((value, i) => {
    const step = steps[i];
    if (!step) return;
    const a = step.actor;
    const o = other(a);
    switch (step.kind) {
      case "pick":
        s.team[a].push(value);
        break;
      case "ban":
        s.bans[o].push(value);
        break;
      case "self-ban":
        s.bans[a].push(value);
        s.secret[a] = value;
        break;
      case "choose": {
        // Final ban: the tapped fighter is banned, the last one left plays.
        s.bans[o].push(value);
        const rest = remaining(s, o);
        if (rest.length === 1) s.final[o] = rest[0];
        break;
      }
      case "map":
        if (value === "skip") s.mapSkipped = true;
        else s.map = value;
        break;
      case "veto":
        if (value === "veto") {
          s.vetoedMap = s.map;
          s.map = null;
        }
        break;
      case "position":
        s.first = value;
        break;
      default:
        break;
    }
  });

  s.steps = steps;
  s.step = steps[log.length] || null;
  s.stepIndex = log.length;
  s.done = !s.step;
  return s;
}

/** Fighters of `side` still in play (picked and not banned). */
export function remaining(s, side) {
  return s.team[side].filter((h) => !s.bans[side].includes(h));
}

/** The fighters (or nothing) the current actor chooses from, for hero steps. */
export function heroPoolForStep(s, draftPool) {
  const step = s.step;
  if (!step) return [];
  const a = step.actor;
  switch (step.kind) {
    case "pick":
      return draftPool;
    case "ban":
    case "choose":
      return remaining(s, other(a));
    case "self-ban":
      return remaining(s, a);
    default:
      return [];
  }
}

export function stepIsHeroChoice(step) {
  return step && ["pick", "ban", "self-ban", "choose"].includes(step.kind);
}

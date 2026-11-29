import { loadMatchupData } from "./load-data.js?v=dev";
import { getRecommendations } from "./engine.js?v=dev";
import {
  TEAM_SIZE,
  buildSteps,
  deriveState,
  remaining,
  heroPoolForStep,
  stepIsHeroChoice,
} from "./flow.js?v=dev";
import { chooseRecs, mapRecs, vetoAdvice, headToHead } from "./endgame.js?v=dev";
import { BOXES } from "./boxes.js?v=dev";
import {
  loadExcluded,
  isExcluded,
  setExcluded,
  resetExcludedToDefault,
  clearExcluded,
  getExcluded,
  isMapExcluded,
  setMapExcluded,
  clearExcludedMaps,
  getExcludedMaps,
} from "./pool.js?v=dev";

const STORAGE_KEY = "unmatched-match-v3";
const UI_KEY = "unmatched-ui-v1";
const REC_SHORT = 5;

/** Fighters added in the latest data refresh — shown with a "new" tag. */
const NEW_FIGHTERS = new Set(["hellboy", "abe-sapien", "liz-sherman", "baba-yaga"]);
const TIER_ORDER = { S: 0, A: 1, B: 2, C: 3, D: 4, F: 5 };

const DATA = {
  heroes: {},
  matchups: {},
  plays: {},
  heroStats: {},
  tierList: {},
  mapStats: {},
  maps: [],
};

/** Persistent match: who leads + every action taken, in order. */
const match = { leader: "me", log: [] };
const ui = { sort: "name", showAll: false };
let S = deriveState("me", []);
let toastTimer = null;

const $ = (sel) => document.querySelector(sel);

/* ---------------- Storage ---------------- */

function safeGet(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
}

function save() {
  safeSet(STORAGE_KEY, JSON.stringify(match));
  safeSet(UI_KEY, JSON.stringify({ sort: ui.sort }));
}

function load() {
  try {
    const raw = safeGet(STORAGE_KEY);
    if (raw) {
      const saved = JSON.parse(raw);
      if (saved.leader === "me" || saved.leader === "opp") match.leader = saved.leader;
      if (Array.isArray(saved.log)) match.log = saved.log;
    }
    const uiRaw = safeGet(UI_KEY);
    if (uiRaw) Object.assign(ui, JSON.parse(uiRaw));
  } catch {
    /* ignore */
  }
}

/* ---------------- Helpers ---------------- */

function allHeroSlugs() {
  return Object.keys(DATA.heroes).filter((s) => !s.includes("-alt-10"));
}

function activePoolSlugs() {
  return allHeroSlugs().filter((s) => !isExcluded(s));
}

function heroLabel(slug) {
  return DATA.heroes[slug] || slug;
}

function heroTier(slug) {
  return DATA.tierList[slug]?.tier || null;
}

function ctx() {
  return { ...DATA, labelHero: heroLabel };
}

function tierBadge(tier) {
  const span = document.createElement("span");
  span.className = `tier tier-${tier || "none"}`;
  span.textContent = tier || "–";
  return span;
}

function roleName(side) {
  const role = side === match.leader ? "Leader" : "Follower";
  return `${role} (${side === "me" ? "you" : "opp"})`;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function pctClass(p) {
  if (p >= 0.53) return "pct-good";
  if (p <= 0.47) return "pct-bad";
  return "pct-mid";
}

function pctText(p) {
  return `${Math.round(p * 100)}%`;
}

function draftPool() {
  const taken = new Set([
    ...S.team.me,
    ...S.team.opp,
  ]);
  return activePoolSlugs().filter((h) => !taken.has(h) && DATA.matchups[h]);
}

function mapPool() {
  return DATA.maps.filter((m) => !isMapExcluded(m) && m !== S.vetoedMap);
}

/* ---------------- Actions ---------------- */

function recompute() {
  S = deriveState(match.leader, match.log);
}

function describeAction(step, value) {
  const you = step.actor === "me";
  switch (step.kind) {
    case "pick":
      return you ? `You picked ${heroLabel(value)}` : `Opponent picked ${heroLabel(value)}`;
    case "ban":
      return you ? `You banned ${heroLabel(value)}` : `Opponent banned your ${heroLabel(value)}`;
    case "self-ban":
      return you ? "Your secret ban saved" : `Opponent dropped ${heroLabel(value)}`;
    case "choose":
      return you
        ? `Opponent will play ${heroLabel(value)}`
        : `You will play ${heroLabel(value)}`;
    case "map":
      return `Map: ${value}`;
    case "veto":
      return value === "veto" ? "Map vetoed — leader re-picks" : "Map accepted";
    case "position":
      return value === "me" ? "You move first" : "Opponent moves first";
    default:
      return "";
  }
}

function act(value, { fromGrid = false } = {}) {
  if (S.done) return;
  const step = S.step;
  match.log.push(value);
  ui.showAll = false;
  save();
  const search = $("#search");
  if (search.value) search.value = "";
  recompute();
  render();
  showToast(describeAction(step, value), true);
  if (fromGrid) $("#rec-title").scrollIntoView({ behavior: "smooth", block: "center" });
  if (navigator.vibrate) navigator.vibrate(12);
}

function undo() {
  if (!match.log.length) return;
  match.log.pop();
  ui.showAll = false;
  save();
  recompute();
  render();
  showToast("Undone", false);
}

function resetAll() {
  match.log = [];
  ui.showAll = false;
  save();
  recompute();
  render();
}

function setLeader(side) {
  match.leader = side;
  resetAll();
}

function showToast(text, withUndo) {
  const t = $("#toast");
  t.replaceChildren(el("span", null, text));
  if (withUndo) {
    const btn = el("button", null, "Undo");
    btn.type = "button";
    btn.addEventListener("click", () => {
      t.hidden = true;
      undo();
    });
    t.appendChild(btn);
  }
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    t.hidden = true;
  }, 3200);
}

/* ---------------- Top bar ---------------- */

function stepLabel(step) {
  switch (step.kind) {
    case "pick":
      return `Pick ${step.n}/8 · ${roleName(step.actor)}`;
    case "ban":
      return `Ban opponent · ${roleName(step.actor)}`;
    case "self-ban":
      return step.actor === "me"
        ? "Secret self-ban · hide screen"
        : "Secret self-ban · their choice";
    case "choose":
      return step.actor === "me"
        ? "Choose who opponent plays"
        : "Opponent chooses who you play";
    case "map":
      return `${step.repick ? "Map re-pick" : "Map pick"} · ${roleName(step.actor)}`;
    case "veto":
      return `Map veto · ${roleName(step.actor)}`;
    case "position":
      return `Turn order · ${roleName(step.actor)}`;
    default:
      return "";
  }
}

function renderTopbar() {
  const bar = $("#topbar");
  const player = S.step?.actor ?? null;
  bar.classList.toggle("turn-me", player === "me");
  bar.classList.toggle("turn-opp", player === "opp");
  $("#turn-chip").textContent = S.done
    ? "Ready to play"
    : player === "me"
      ? "Your turn"
      : "Opponent's turn";
  $("#phase-label").textContent = S.done ? "Draft complete" : stepLabel(S.step);
  $("#btn-undo").disabled = match.log.length === 0;

  const prog = $("#progress");
  prog.replaceChildren();
  S.steps.forEach((s, i) => {
    const seg = el("span");
    if (i < S.stepIndex) seg.className = s.actor === "me" ? "done-me" : "done-opp";
    else if (i === S.stepIndex) seg.className = "current";
    prog.appendChild(seg);
  });

  document.documentElement.style.setProperty(
    "--topbar-h",
    `${bar.getBoundingClientRect().height}px`
  );
}

/* ---------------- Setup + teams ---------------- */

function renderSetup() {
  $("#setup-panel").hidden = match.log.length > 0;
  document.querySelectorAll(".seg").forEach((b) => {
    b.setAttribute("aria-checked", String(b.dataset.leader === match.leader));
  });
}

function renderTeamSlots(list, side) {
  list.replaceChildren();
  const team = S.team[side];
  const nextHere = S.step?.kind === "pick" && S.step.actor === side;

  for (let i = 0; i < TEAM_SIZE; i++) {
    const slug = team[i];
    if (!slug) {
      const li = el("li", "slot empty", "—");
      if (nextHere && i === team.length) {
        li.classList.add("next");
        li.textContent = side === "me" ? "Your pick…" : "Their pick…";
      }
      list.appendChild(li);
      continue;
    }
    const li = el("li", "slot");
    li.append(tierBadge(heroTier(slug)), el("span", "slot-name", heroLabel(slug)));
    let tag = null;
    if (S.final[side] === slug) {
      li.classList.add("final");
      tag = el("span", "slot-tag tag-plays", "plays");
    } else if (S.out[side] === slug) {
      li.classList.add("banned");
      tag = el("span", "slot-tag tag-out", "out");
    } else if (S.bans[side].includes(slug)) {
      li.classList.add("banned");
      const secret = S.secret[side] === slug;
      if (secret) li.classList.add("secret");
      tag = el("span", "slot-tag", secret ? "self" : "ban");
    }
    if (tag) li.appendChild(tag);
    list.appendChild(li);
  }
}

function renderMatchInfo() {
  const box = $("#match-info");
  box.replaceChildren();
  const chips = [];
  if (S.vetoedMap) chips.push(el("span", "info-chip vetoed", `🗺 ${S.vetoedMap}`));
  if (S.map) chips.push(el("span", "info-chip", `🗺 ${S.map}`));
  if (S.first) {
    chips.push(
      el("span", "info-chip", S.first === "me" ? "▶ You move first" : "▶ Opponent moves first")
    );
  }
  box.append(...chips);
  box.hidden = chips.length === 0;
}

function renderTeams() {
  renderTeamSlots($("#my-team"), "me");
  renderTeamSlots($("#opp-team"), "opp");
  renderMatchInfo();
}

/* ---------------- Recommendation cards ---------------- */

function recCard({ rank, tier, name, pct, sub, reason, onClick }) {
  const li = el("li");
  const btn = el("button", "rec-item");
  btn.type = "button";
  const main = el("span", "rec-main");
  if (tier !== undefined) main.appendChild(tierBadge(tier));
  main.appendChild(el("span", "rec-name", name));
  const p = el("span", `rec-pct ${pctClass(pct)}`, pctText(pct));
  p.appendChild(el("small", null, sub || "est."));
  btn.append(el("span", "rec-rank", rank), main, p, el("span", "rec-reason", reason));
  btn.addEventListener("click", onClick);
  li.appendChild(btn);
  return li;
}

function setRecHint(html) {
  const hint = $("#rec-hint");
  hint.hidden = !html;
  hint.innerHTML = html || "";
}

function heroReason(r) {
  const bits = [r.label];
  if (r.note) bits.push(r.note);
  bits.push(
    r.games > 0
      ? `${r.games} league game${r.games === 1 ? "" : "s"}`
      : "no direct games · tier estimate"
  );
  return bits.join(" · ");
}

function renderDraftRecs(list) {
  const step = S.step;
  const actor = step.actor;
  const oppTurn = actor === "opp";
  const mode = step.kind === "pick" ? "pick" : step.kind === "ban" ? "ban-opp" : "ban-self";
  const pool = heroPoolForStep(S, draftPool());

  const titles = {
    pick: oppTurn ? "They'll likely pick" : "Best picks for you",
    "ban-opp": oppTurn ? "They'll likely ban" : "Ban one of theirs",
    "ban-self": oppTurn ? "They may drop" : "Drop your weakest (secret)",
  };
  $("#rec-title").textContent = titles[mode];
  if (mode === "ban-self" && !oppTurn) {
    setRecHint("Both drop one fighter in secret, then reveal. Record yours first.");
  }

  if (!pool.length) {
    list.appendChild(el("li", "rec-muted", "No fighters available for this step."));
    return [];
  }

  const recs = getRecommendations({
    available: pool,
    myTeam: remaining(S, "me"),
    oppTeam: remaining(S, "opp"),
    mode,
    matchups: DATA.matchups,
    plays: DATA.plays,
    heroStats: DATA.heroStats,
    tierList: DATA.tierList,
    allHeroes: activePoolSlugs(),
    draftPool: step.kind === "pick" ? draftPool() : [],
    actor,
    labelHero: heroLabel,
  });

  if (!recs.length) {
    list.appendChild(el("li", "rec-muted", "Not enough league data — pick from the list below."));
    return [];
  }
  return recs.map((r) => ({
    tier: r.tier || heroTier(r.hero),
    name: heroLabel(r.hero),
    pct: r.pct ?? r.score,
    reason: heroReason(r),
    onClick: () => act(r.hero),
  }));
}

function renderChooseRecs() {
  const you = S.step.actor === "me";
  const isLeaderStep = !S.final.me && !S.final.opp;
  $("#rec-title").textContent = you ? "Pick their fighter" : "They'll likely give you";
  if (isLeaderStep) {
    setRecHint(
      you
        ? "You choose which of their 2 they play. Then they choose yours — so assume they hand you your worse option."
        : "Opponent chooses which of your 2 you play. Then you choose theirs."
    );
  } else {
    setRecHint(
      you
        ? "Choose which of their 2 fighters they play."
        : "Opponent chooses which of your 2 you play."
    );
  }
  return chooseRecs(S, ctx()).map((r) => ({
    tier: heroTier(r.hero),
    name: heroLabel(r.hero),
    pct: r.rate,
    sub: "you win",
    reason: `${r.note} · ${r.games > 0 ? `${r.games} league games` : "tier estimate"}`,
    onClick: () => act(r.hero),
  }));
}

function mapCards(rows, oppTurn) {
  const sorted = oppTurn ? [...rows].reverse() : rows;
  return sorted.map((r) => ({
    name: r.map,
    pct: r.rate,
    sub: "you win",
    reason: r.note,
    onClick: () => act(r.map),
  }));
}

function renderMapRecs() {
  const step = S.step;
  const you = step.actor === "me";
  const { base, list } = mapRecs(S, mapPool(), ctx());
  $("#rec-title").textContent = you
    ? step.repick
      ? "Re-pick the map (final)"
      : "Pick the map"
    : "They'll likely pick";
  const baseTxt = `${heroLabel(S.final.me)} vs ${heroLabel(S.final.opp)}: <strong>${pctText(base)}</strong> on an average map.`;
  if (you && !step.repick && list.length > 1) {
    setRecHint(
      `${baseTxt} Your best map will likely be vetoed — then you re-pick, so your real target is #2 (<strong>${list[1].map}</strong>).`
    );
  } else {
    setRecHint(baseTxt);
  }
  return mapCards(list, !you);
}

function renderVeto(actions) {
  const you = S.step.actor === "me";
  const { pickedRec, fallback, veto } = vetoAdvice(S, mapPool(), ctx());
  $("#rec-title").textContent = you ? "Veto this map?" : "Will they veto?";
  if (pickedRec) {
    const after = fallback
      ? you
        ? `If you veto, they'll likely re-pick <strong>${fallback.map}</strong> (${pctText(fallback.rate)}).`
        : `If they veto, your best re-pick is <strong>${fallback.map}</strong> (${pctText(fallback.rate)}).`
      : "";
    setRecHint(
      `<strong>${pickedRec.map}</strong>: you win ~${pctText(pickedRec.rate)}. ${after} ${
        you
          ? veto
            ? "Recommendation: <strong>veto</strong>."
            : "Recommendation: <strong>accept</strong>."
          : veto
            ? "They'll likely veto."
            : "They'll likely accept."
      }`
    );
  }
  const vetoBtn = el("button", "btn danger-fill", you ? "Veto" : "They vetoed");
  const okBtn = el("button", "btn secondary", you ? "Accept" : "They accepted");
  vetoBtn.type = okBtn.type = "button";
  if (you) (veto ? vetoBtn : okBtn).classList.add("recommended");
  vetoBtn.addEventListener("click", () => act("veto"));
  okBtn.addEventListener("click", () => act("accept"));
  actions.append(vetoBtn, okBtn);
}

function renderPosition(actions) {
  const you = S.step.actor === "me";
  $("#rec-title").textContent = you ? "Choose turn order" : "Opponent chooses turn order";
  setRecHint(
    "UMLeague doesn't publish first/second-player stats, so there's no recommendation here."
  );
  const first = el("button", "btn secondary", "I move first");
  const second = el("button", "btn secondary", "Opponent moves first");
  first.type = second.type = "button";
  first.addEventListener("click", () => act("me"));
  second.addEventListener("click", () => act("opp"));
  actions.append(first, second);
}

function renderDone(list) {
  $("#rec-title").textContent = "Final matchup";
  const me = S.final.me;
  const opp = S.final.opp;
  const li = el("li", "rec-done");
  li.appendChild(el("strong", null, `${heroLabel(me)} vs ${heroLabel(opp)}`));
  let text;
  if (S.map) {
    const row = mapRecs(S, [S.map], ctx()).list[0];
    text = `On ${S.map}: you win ~${pctText(row.rate)}. ${S.first === "me" ? "You move" : "Opponent moves"} first. Good luck!`;
  } else {
    text = `Est. ${pctText(headToHead(me, opp, ctx()).rate)} for you. Good luck!`;
  }
  li.appendChild(el("span", "rec-reason", text));
  list.appendChild(li);
}

function renderRecommendations() {
  const list = $("#rec-list");
  const actions = $("#rec-actions");
  const more = $("#btn-more");
  list.replaceChildren();
  actions.replaceChildren();
  actions.hidden = true;
  more.hidden = true;
  setRecHint("");

  if (S.done) {
    renderDone(list);
    return;
  }

  let cards = [];
  switch (S.step.kind) {
    case "pick":
    case "ban":
    case "self-ban":
      cards = renderDraftRecs(list);
      break;
    case "choose":
      cards = renderChooseRecs();
      break;
    case "map":
      cards = renderMapRecs();
      break;
    case "veto":
      renderVeto(actions);
      actions.hidden = false;
      return;
    case "position":
      renderPosition(actions);
      actions.hidden = false;
      return;
    default:
      return;
  }

  const shown = ui.showAll ? cards : cards.slice(0, REC_SHORT);
  shown.forEach((c, i) => list.appendChild(recCard({ ...c, rank: i + 1 })));
  if (cards.length > REC_SHORT) {
    more.hidden = false;
    more.textContent = ui.showAll ? "Show fewer" : `Show ${cards.length - REC_SHORT} more`;
  }
}

/* ---------------- Grid (fighters or maps) ---------------- */

function sortSlugs(slugs) {
  const byName = (a, b) => heroLabel(a).localeCompare(heroLabel(b), "en");
  if (ui.sort === "tier") {
    return [...slugs].sort((a, b) => {
      const ta = TIER_ORDER[heroTier(a)] ?? 9;
      const tb = TIER_ORDER[heroTier(b)] ?? 9;
      if (ta !== tb) return ta - tb;
      const ba = DATA.tierList[a]?.bt ?? 0;
      const bb = DATA.tierList[b]?.bt ?? 0;
      return bb - ba || byName(a, b);
    });
  }
  return [...slugs].sort(byName);
}

function renderGrid() {
  const grid = $("#hero-grid");
  const panel = $("#grid-panel");
  grid.replaceChildren();

  const step = S.step;
  const isHero = stepIsHeroChoice(step);
  const isMap = step?.kind === "map";
  panel.hidden = !isHero && !isMap;
  if (panel.hidden) return;

  const you = step.actor === "me";
  const verb = {
    pick: "pick",
    ban: "ban",
    "self-ban": "self-ban",
    choose: "choice",
    map: "map",
  }[step.kind];
  $("#grid-title").textContent = you ? `Tap your ${verb}` : `Tap opponent's ${verb}`;
  $(".sort-toggle").hidden = isMap;
  $("#search").placeholder = isMap ? "Search map…" : "Search fighter…";
  document.querySelectorAll(".chip-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.sort === ui.sort);
  });

  const q = $("#search").value.trim().toLowerCase();

  if (isMap) {
    const { list } = mapRecs(S, mapPool(), ctx());
    const rows = list
      .filter((r) => !q || r.map.toLowerCase().includes(q))
      .sort((a, b) => a.map.localeCompare(b.map, "en"));
    if (!rows.length) {
      grid.appendChild(el("p", "grid-empty", q ? "No map matches." : "No maps left."));
      return;
    }
    for (const r of rows) {
      const btn = el("button", "hero-btn map-btn");
      btn.type = "button";
      btn.append(
        el("span", null, r.map),
        el("span", `map-pct ${pctClass(r.rate)}`, pctText(r.rate))
      );
      btn.addEventListener("click", () => act(r.map, { fromGrid: true }));
      grid.appendChild(btn);
    }
    return;
  }

  const pool = sortSlugs(heroPoolForStep(S, draftPool())).filter(
    (s) => !q || heroLabel(s).toLowerCase().includes(q)
  );
  if (!pool.length) {
    grid.appendChild(
      el("p", "grid-empty", q ? "No fighter matches your search." : "Nothing to choose.")
    );
    return;
  }
  for (const slug of pool) {
    const btn = el("button", "hero-btn");
    btn.type = "button";
    if (NEW_FIGHTERS.has(slug)) btn.classList.add("is-new");
    btn.append(tierBadge(heroTier(slug)), el("span", null, heroLabel(slug)));
    btn.addEventListener("click", () => act(slug, { fromGrid: true }));
    grid.appendChild(btn);
  }
}

/* ---------------- Excluded tab ---------------- */

function checkRow(text, checked, onChange, badge) {
  const label = el("label", "pool-row");
  const cb = el("input");
  cb.type = "checkbox";
  cb.checked = checked;
  cb.addEventListener("change", () => onChange(cb.checked));
  label.appendChild(cb);
  if (badge) label.appendChild(badge);
  label.appendChild(el("span", "pool-name", text));
  return label;
}

function renderPoolTab() {
  const list = $("#pool-list");
  list.replaceChildren();
  const q = ($("#pool-search")?.value || "").trim().toLowerCase();
  const sorted = [...allHeroSlugs()].sort((a, b) =>
    heroLabel(a).localeCompare(heroLabel(b), "en")
  );
  for (const slug of sorted) {
    if (q && !heroLabel(slug).toLowerCase().includes(q)) continue;
    list.appendChild(
      checkRow(
        heroLabel(slug),
        isExcluded(slug),
        (v) => {
          setExcluded(slug, v);
          renderPoolCount();
          render();
        },
        tierBadge(heroTier(slug))
      )
    );
  }

  const maps = $("#map-pool-list");
  maps.replaceChildren();
  for (const m of DATA.maps) {
    if (q && !m.toLowerCase().includes(q)) continue;
    maps.appendChild(
      checkRow(m, isMapExcluded(m), (v) => {
        setMapExcluded(m, v);
        renderPoolCount();
        render();
      })
    );
  }
  renderBoxes();
  renderPoolCount();
}

/* ---------------- Boxes ---------------- */

function boxItems(box) {
  const fighters = box.fighters.filter((h) => DATA.heroes[h]);
  const maps = box.maps.filter((m) => DATA.maps.includes(m));
  return { fighters, maps };
}

/** "owned" = every fighter + map included, "none" = all excluded, else "partial". */
function boxState(box) {
  const { fighters, maps } = boxItems(box);
  const total = fighters.length + maps.length;
  const on =
    fighters.filter((h) => !isExcluded(h)).length +
    maps.filter((m) => !isMapExcluded(m)).length;
  if (on === total) return "owned";
  if (on === 0) return "none";
  return "partial";
}

function setBox(box, owned) {
  const { fighters, maps } = boxItems(box);
  // Keep items that another fully owned box also contains (e.g. Bruce Lee).
  const keepF = new Set();
  const keepM = new Set();
  if (!owned) {
    for (const b of BOXES) {
      if (b === box || boxState(b) !== "owned") continue;
      b.fighters.forEach((h) => keepF.add(h));
      b.maps.forEach((m) => keepM.add(m));
    }
  }
  for (const h of fighters) if (!keepF.has(h)) setExcluded(h, !owned);
  for (const m of maps) if (!keepM.has(m)) setMapExcluded(m, !owned);
}

function setAllBoxes(owned) {
  for (const h of allHeroSlugs()) setExcluded(h, !owned);
  for (const m of DATA.maps) setMapExcluded(m, !owned);
  renderPoolTab();
  render();
}

function renderBoxes() {
  const list = $("#box-list");
  list.replaceChildren();
  let owned = 0;
  for (const box of BOXES) {
    const state = boxState(box);
    if (state === "owned") owned++;
    const btn = el("button", "box-row");
    btn.type = "button";
    btn.dataset.state = state;
    btn.setAttribute("aria-pressed", String(state === "owned"));
    const { fighters, maps } = boxItems(box);
    const text = el("span", "box-text");
    text.append(
      el("span", "box-name", box.name),
      el(
        "span",
        "box-items",
        [fighters.map(heroLabel).join(", "), maps.join(", ")].filter(Boolean).join(" · ")
      )
    );
    const mark = state === "owned" ? "✓" : state === "partial" ? "–" : "";
    btn.append(el("span", "box-check", mark), text);
    btn.addEventListener("click", () => {
      setBox(box, state !== "owned");
      renderPoolTab();
      render();
    });
    list.appendChild(btn);
  }
  $("#boxes-count").textContent = `${owned} of ${BOXES.length} boxes fully selected`;
  $("#boxes-summary").textContent = `${owned}/${BOXES.length}`;
}

function renderPoolCount() {
  const excluded = getExcluded();
  const summary = `${excluded.size} excluded · ${activePoolSlugs().length} of ${allHeroSlugs().length} fighters in pool`;
  $("#pool-count").textContent = summary;
  $("#pool-tab-count").textContent = summary;
  $("#fighters-summary").textContent = `${activePoolSlugs().length}/${allHeroSlugs().length} in pool`;
  const xm = getExcludedMaps();
  $("#maps-count").textContent = `${xm.size} excluded · ${DATA.maps.length - xm.size} of ${DATA.maps.length} maps available`;
  $("#maps-summary").textContent = `${DATA.maps.length - xm.size}/${DATA.maps.length} available`;
}

/* ---------------- Render + events ---------------- */

function render() {
  renderSetup();
  renderTeams();
  renderRecommendations();
  renderGrid();
  renderTopbar();
}

function bindUi() {
  document.querySelectorAll(".tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tab = btn.dataset.tab;
      document.querySelectorAll(".tab").forEach((b) => {
        b.classList.toggle("active", b.dataset.tab === tab);
        b.setAttribute("aria-selected", String(b.dataset.tab === tab));
      });
      $("#panel-draft").hidden = tab !== "draft";
      $("#panel-pool").hidden = tab !== "pool";
      window.scrollTo({ top: 0 });
    });
  });

  $("#btn-pool-default").addEventListener("click", () => {
    resetExcludedToDefault();
    renderPoolTab();
    render();
  });
  $("#btn-pool-all").addEventListener("click", () => {
    clearExcluded();
    renderPoolTab();
    render();
  });
  $("#btn-maps-all").addEventListener("click", () => {
    clearExcludedMaps();
    renderPoolTab();
    render();
  });
  $("#pool-search").addEventListener("input", renderPoolTab);
  bindCollapsibles();
  $("#btn-boxes-all").addEventListener("click", () => setAllBoxes(true));
  $("#btn-boxes-none").addEventListener("click", () => setAllBoxes(false));

  $("#btn-reset").addEventListener("click", () => {
    if (confirm("Reset the whole match?")) resetAll();
  });
  $("#btn-undo").addEventListener("click", undo);
  $("#btn-more").addEventListener("click", () => {
    ui.showAll = !ui.showAll;
    renderRecommendations();
  });

  document.querySelectorAll(".seg").forEach((b) => {
    b.addEventListener("click", () => {
      if (b.dataset.leader !== match.leader) setLeader(b.dataset.leader);
    });
  });
  $("#btn-random").addEventListener("click", () => {
    const side = Math.random() < 0.5 ? "me" : "opp";
    setLeader(side);
    showToast(side === "me" ? "🎲 You are the leader" : "🎲 Opponent is the leader", false);
  });

  document.querySelectorAll(".chip-btn").forEach((b) => {
    b.addEventListener("click", () => {
      ui.sort = b.dataset.sort;
      save();
      renderGrid();
    });
  });

  $("#search").addEventListener("input", renderGrid);
  $("#search").addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    const first = $("#hero-grid .hero-btn");
    if (first) first.click();
  });

  window.addEventListener("resize", renderTopbar);
}

const SECTIONS_KEY = "unmatched-sections-v1";

/** Remember which Excluded-tab sections are open. */
function bindCollapsibles() {
  let saved = {};
  try {
    saved = JSON.parse(safeGet(SECTIONS_KEY) || "{}");
  } catch {
    /* ignore */
  }
  document.querySelectorAll("details[data-section]").forEach((d) => {
    const key = d.dataset.section;
    if (key in saved) d.open = !!saved[key];
    d.addEventListener("toggle", () => {
      saved[key] = d.open;
      safeSet(SECTIONS_KEY, JSON.stringify(saved));
    });
  });
}

async function loadUpdatedDate() {
  try {
    const txt = await fetch("data/SOURCE.txt").then((r) => r.text());
    const m = txt.match(/Updated:\s*(\S+)/);
    if (m) $("#data-updated").textContent = `Data updated ${m[1]}`;
  } catch {
    /* ignore */
  }
}

async function init() {
  try {
    Object.assign(DATA, await loadMatchupData());
  } catch (err) {
    $("#phase-label").textContent = `Failed to load data: ${err.message}`;
    return;
  }
  loadExcluded();
  load();
  // Drop a saved log that no longer fits the flow (e.g. after an app update).
  if (match.log.length > buildSteps(match.leader, match.log).length) match.log = [];
  recompute();
  bindUi();
  renderPoolTab();
  render();
  loadUpdatedDate();
}

init();

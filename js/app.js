import { loadMatchupData } from "./load-data.js";
import {
  getRecommendations,
  getWinRate,
  getPlays,
  PHASES,
  draftTurnOrder,
  actorForPhase,
  roleLabel,
} from "./engine.js";
import {
  loadExcluded,
  isExcluded,
  setExcluded,
  resetExcludedToDefault,
  clearExcluded,
  getExcluded,
} from "./pool.js";

const STORAGE_KEY = "unmatched-draft-v2";
const UI_KEY = "unmatched-ui-v1";
const TEAM_SIZE = 4;
const REC_SHORT = 5;
const HISTORY_LIMIT = 30;

/** Fighters added in the latest data refresh — shown with a "new" tag. */
const NEW_FIGHTERS = new Set(["hellboy", "abe-sapien", "liz-sherman", "baba-yaga"]);
const TIER_ORDER = { S: 0, A: 1, B: 2, C: 3, D: 4, F: 5 };

let HERO_NAMES = {};
let MATCHUPS = {};
let MATCHUP_PLAYS = {};
let HERO_STATS = {};
let TIER_LIST = {};

const state = {
  phaseIndex: 0,
  stepIndex: 0,
  leader: "me",
  myTeam: [],
  oppTeam: [],
  myBans: [],
  oppBans: [],
  mySecretBan: null,
  oppSecretBan: null,
};

let history = [];
const ui = { sort: "name", showAll: false };
let draftOrder = [];
let toastTimer = null;

const $ = (sel) => document.querySelector(sel);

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
  safeSet(STORAGE_KEY, JSON.stringify({ ...state, history }));
  safeSet(UI_KEY, JSON.stringify({ sort: ui.sort }));
}

function load() {
  try {
    const raw = safeGet(STORAGE_KEY);
    if (raw) {
      const saved = JSON.parse(raw);
      history = Array.isArray(saved.history) ? saved.history : [];
      delete saved.history;
      Object.assign(state, saved);
    }
    const uiRaw = safeGet(UI_KEY);
    if (uiRaw) Object.assign(ui, JSON.parse(uiRaw));
  } catch {
    /* ignore */
  }
}

function snapshot() {
  return JSON.parse(JSON.stringify(state));
}

function pushHistory() {
  history.push(snapshot());
  if (history.length > HISTORY_LIMIT) history.shift();
}

function allHeroSlugs() {
  return Object.keys(HERO_NAMES).filter((s) => !s.includes("-alt-10"));
}

/** Fighters in the active pool (draft / bans / recommendations). */
function activePoolSlugs() {
  return allHeroSlugs().filter((s) => !isExcluded(s));
}

function heroLabel(slug) {
  return HERO_NAMES[slug] || slug;
}

function heroTier(slug) {
  return TIER_LIST[slug]?.tier || null;
}

function tierBadge(tier) {
  const span = document.createElement("span");
  span.className = `tier tier-${tier || "none"}`;
  span.textContent = tier || "–";
  return span;
}

function isDone() {
  return state.phaseIndex >= PHASES.length;
}

function currentPhase() {
  return PHASES[state.phaseIndex] || PHASES[PHASES.length - 1];
}

function isDraftPhase() {
  return !isDone() && currentPhase().kind === "draft";
}

function isSecretSelfBanPhase() {
  return !isDone() && currentPhase().id === "ban-self-secret";
}

function activePlayer() {
  if (isDone()) return null;
  const phase = currentPhase();
  if (isDraftPhase()) return draftOrder[state.stepIndex] || "me";
  if (isSecretSelfBanPhase()) {
    if (state.stepIndex === 0) return "me";
    if (state.stepIndex === 1) return "opp";
    return null;
  }
  return actorForPhase(phase, state.leader);
}

/** Every action in order, for the progress bar: [{ actor, kind }] */
function allSteps() {
  const steps = draftOrder.map((actor) => ({ actor, kind: "pick" }));
  for (const phase of PHASES.slice(1)) {
    if (phase.id === "ban-self-secret") {
      steps.push({ actor: "me", kind: "ban" }, { actor: "opp", kind: "ban" });
    } else {
      steps.push({ actor: actorForPhase(phase, state.leader), kind: "ban" });
    }
  }
  return steps;
}

function globalStepIndex() {
  if (isDone()) return allSteps().length;
  if (state.phaseIndex === 0) return state.stepIndex;
  let idx = 8;
  for (let i = 1; i < state.phaseIndex; i++) {
    idx += PHASES[i].id === "ban-self-secret" ? 2 : 1;
  }
  return idx + state.stepIndex;
}

function takenSet() {
  return new Set([
    ...state.myTeam,
    ...state.oppTeam,
    ...state.myBans,
    ...state.oppBans,
  ]);
}

function availablePool() {
  const taken = takenSet();
  return activePoolSlugs().filter((h) => !taken.has(h) && MATCHUPS[h]);
}

function banPoolFor(actor) {
  const phase = currentPhase();
  if (phase.kind === "ban-opp") {
    if (actor === "me") {
      return state.oppTeam.filter((h) => !state.oppBans.includes(h));
    }
    return state.myTeam.filter((h) => !state.myBans.includes(h));
  }
  if (actor === "me") {
    return state.myTeam.filter((h) => !state.myBans.includes(h));
  }
  return state.oppTeam.filter((h) => !state.oppBans.includes(h));
}

function currentPool() {
  if (isDone()) return [];
  const actor = activePlayer();
  if (isDraftPhase()) return availablePool();
  return actor ? banPoolFor(actor) : [];
}

function recommendationMode() {
  const phase = currentPhase();
  if (phase.kind === "draft") return "pick";
  if (phase.kind === "ban-opp") return "ban-opp";
  return "ban-self";
}

function canAct() {
  return activePlayer() === "me";
}

function nextStep() {
  if (isDraftPhase()) {
    state.stepIndex++;
    if (state.stepIndex >= 8) {
      state.phaseIndex = 1;
      state.stepIndex = 0;
    }
    return;
  }

  if (isSecretSelfBanPhase()) {
    state.stepIndex++;
    if (state.stepIndex >= 2) {
      state.phaseIndex++;
      state.stepIndex = 0;
    }
    return;
  }

  state.phaseIndex++;
  state.stepIndex = 0;
}

/** Applies the current step for whoever is acting; returns a toast message. */
function applyAction(slug) {
  const mine = canAct();
  const name = heroLabel(slug);
  let msg;

  if (isDraftPhase()) {
    (mine ? state.myTeam : state.oppTeam).push(slug);
    msg = mine ? `You picked ${name}` : `Opponent picked ${name}`;
  } else if (isSecretSelfBanPhase()) {
    if (mine) {
      state.mySecretBan = slug;
      state.myBans.push(slug);
      msg = "Your secret ban saved";
    } else {
      state.oppSecretBan = slug;
      state.oppBans.push(slug);
      msg = `Opponent dropped ${name}`;
    }
  } else {
    (mine ? state.oppBans : state.myBans).push(slug);
    msg = mine ? `You banned ${name}` : `Opponent banned your ${name}`;
  }
  return msg;
}

function selectHero(slug, { fromGrid = false } = {}) {
  if (isDone()) return;
  pushHistory();
  const msg = applyAction(slug);
  nextStep();
  ui.showAll = false;
  save();

  const search = $("#search");
  if (search.value) search.value = "";
  render();
  showToast(msg, true);

  if (fromGrid) {
    $("#rec-title").scrollIntoView({ behavior: "smooth", block: "center" });
  }
  if (navigator.vibrate) navigator.vibrate(12);
}

function undo() {
  const prev = history.pop();
  if (!prev) return;
  Object.assign(state, prev);
  draftOrder = draftTurnOrder(state.leader);
  ui.showAll = false;
  save();
  render();
  showToast("Undone", false);
}

function resetAll() {
  state.phaseIndex = 0;
  state.stepIndex = 0;
  state.myTeam = [];
  state.oppTeam = [];
  state.myBans = [];
  state.oppBans = [];
  state.mySecretBan = null;
  state.oppSecretBan = null;
  history = [];
  ui.showAll = false;
  draftOrder = draftTurnOrder(state.leader);
  save();
  render();
}

function showToast(text, withUndo) {
  const el = $("#toast");
  el.replaceChildren();
  const span = document.createElement("span");
  span.textContent = text;
  el.appendChild(span);
  if (withUndo) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = "Undo";
    btn.addEventListener("click", () => {
      el.hidden = true;
      undo();
    });
    el.appendChild(btn);
  }
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, 3200);
}

/* ---------------- Rendering ---------------- */

function renderTopbar() {
  const bar = $("#topbar");
  const player = activePlayer();
  const phase = currentPhase();
  let label;

  if (isDone()) {
    label = "Draft complete";
  } else if (isDraftPhase()) {
    const who = draftOrder[state.stepIndex];
    const role =
      who === state.leader
        ? roleLabel("leader", state.leader)
        : roleLabel("follower", state.leader);
    label = `Pick ${state.stepIndex + 1}/8 · ${role}`;
  } else if (isSecretSelfBanPhase()) {
    label =
      state.stepIndex === 0
        ? "Secret self-ban · hide screen"
        : "Secret self-ban · their choice";
  } else {
    label = `${phase.label} · ${roleLabel(phase.role, state.leader)}`;
  }

  const chip = $("#turn-chip");
  bar.classList.toggle("turn-me", player === "me");
  bar.classList.toggle("turn-opp", player === "opp");
  if (isDone()) chip.textContent = "Done";
  else if (player === "me") chip.textContent = "Your turn";
  else chip.textContent = "Opponent's turn";

  $("#phase-label").textContent = label;
  $("#btn-undo").disabled = history.length === 0;

  const prog = $("#progress");
  prog.replaceChildren();
  const steps = allSteps();
  const cur = globalStepIndex();
  steps.forEach((s, i) => {
    const seg = document.createElement("span");
    if (i < cur) seg.className = s.actor === "me" ? "done-me" : "done-opp";
    else if (i === cur) seg.className = "current";
    prog.appendChild(seg);
  });

  document.documentElement.style.setProperty(
    "--topbar-h",
    `${bar.getBoundingClientRect().height}px`
  );
}

function renderSetup() {
  const started = state.myTeam.length + state.oppTeam.length > 0;
  $("#setup-panel").hidden = started;
  document.querySelectorAll(".seg").forEach((b) => {
    b.setAttribute("aria-checked", String(b.dataset.leader === state.leader));
  });
}

function renderTeamSlots(el, team, bans, secretBan, side) {
  el.replaceChildren();
  const active = activePlayer();
  const nextHere = isDraftPhase() && active === side;
  const remaining = team.filter((h) => !bans.includes(h));

  for (let i = 0; i < TEAM_SIZE; i++) {
    const li = document.createElement("li");
    const slug = team[i];
    if (!slug) {
      li.className = "slot empty";
      if (nextHere && i === team.length) {
        li.classList.add("next");
        li.textContent = side === "me" ? "Your pick…" : "Their pick…";
      } else {
        li.textContent = "—";
      }
      el.appendChild(li);
      continue;
    }
    li.className = "slot";
    li.appendChild(tierBadge(heroTier(slug)));
    const name = document.createElement("span");
    name.className = "slot-name";
    name.textContent = heroLabel(slug);
    li.appendChild(name);
    if (bans.includes(slug)) {
      li.classList.add("banned");
      const tag = document.createElement("span");
      tag.className = "slot-tag";
      tag.textContent = slug === secretBan ? "self" : "ban";
      if (slug === secretBan) li.classList.add("secret");
      li.appendChild(tag);
    } else if (isDone() && remaining.length === 1) {
      li.classList.add("final");
    }
    el.appendChild(li);
  }
}

function renderTeams() {
  renderTeamSlots($("#my-team"), state.myTeam, state.myBans, state.mySecretBan, "me");
  renderTeamSlots($("#opp-team"), state.oppTeam, state.oppBans, state.oppSecretBan, "opp");
  $("#secret-status").hidden = true;
}

function pctClass(p) {
  if (p >= 0.53) return "pct-good";
  if (p <= 0.47) return "pct-bad";
  return "pct-mid";
}

function buildReason(r) {
  const bits = [r.label];
  if (r.note) bits.push(r.note);
  if (r.games > 0) {
    bits.push(`${r.games} league game${r.games === 1 ? "" : "s"}`);
  } else {
    bits.push("no direct games · tier estimate");
  }
  return bits.join(" · ");
}

function renderDoneSummary(list) {
  const mine = state.myTeam.filter((h) => !state.myBans.includes(h));
  const theirs = state.oppTeam.filter((h) => !state.oppBans.includes(h));
  const li = document.createElement("li");
  li.className = "rec-done";
  if (mine.length === 1 && theirs.length === 1) {
    const rate = getWinRate(mine[0], theirs[0], MATCHUPS, MATCHUP_PLAYS);
    const games = getPlays(mine[0], theirs[0], MATCHUP_PLAYS);
    const strong = document.createElement("strong");
    strong.textContent = `${heroLabel(mine[0])} vs ${heroLabel(theirs[0])}`;
    const p = document.createElement("span");
    p.className = "rec-reason";
    p.textContent =
      rate != null
        ? `League record: ${Math.round(rate * 100)}% win over ${games} game${games === 1 ? "" : "s"}. Good luck!`
        : "No league games for this matchup yet. Good luck!";
    li.append(strong, p);
  } else {
    li.className = "rec-muted";
    li.textContent = "All picks and bans done.";
  }
  list.appendChild(li);
}

function renderRecommendations() {
  const list = $("#rec-list");
  const more = $("#btn-more");
  list.replaceChildren();
  more.hidden = true;

  if (isDone()) {
    $("#rec-title").textContent = "Final matchup";
    renderDoneSummary(list);
    return;
  }

  const actor = activePlayer();
  if (!actor) return;
  const oppTurn = actor === "opp";
  const mode = recommendationMode();
  const pool = currentPool();

  const titles = {
    pick: oppTurn ? "They'll likely pick" : "Best picks for you",
    "ban-opp": oppTurn ? "They'll likely ban" : "Ban one of theirs",
    "ban-self": oppTurn ? "They may drop" : "Drop your weakest (secret)",
  };
  $("#rec-title").textContent = titles[mode];

  if (!pool.length) {
    list.innerHTML = '<li class="rec-muted">No fighters available for this step.</li>';
    return;
  }

  const myActive = state.myTeam.filter((h) => !state.myBans.includes(h));
  const oppActive = state.oppTeam.filter((h) => !state.oppBans.includes(h));
  const taken = takenSet();
  const draftPool = isDraftPhase()
    ? activePoolSlugs().filter((h) => !taken.has(h) && MATCHUPS[h])
    : [];

  const recs = getRecommendations({
    available: pool,
    myTeam: myActive,
    oppTeam: oppActive,
    mode,
    matchups: MATCHUPS,
    plays: MATCHUP_PLAYS,
    heroStats: HERO_STATS,
    tierList: TIER_LIST,
    allHeroes: activePoolSlugs(),
    draftPool,
    actor,
    labelHero: heroLabel,
  });

  if (!recs.length) {
    list.innerHTML = '<li class="rec-muted">Not enough league data — pick from the list below.</li>';
    return;
  }

  const shown = ui.showAll ? recs : recs.slice(0, REC_SHORT);
  shown.forEach((r, i) => {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "rec-item";

    const rank = document.createElement("span");
    rank.className = "rec-rank";
    rank.textContent = i + 1;

    const main = document.createElement("span");
    main.className = "rec-main";
    main.appendChild(tierBadge(r.tier || heroTier(r.hero)));
    const name = document.createElement("span");
    name.className = "rec-name";
    name.textContent = heroLabel(r.hero);
    main.appendChild(name);

    const pct = document.createElement("span");
    const p = r.pct ?? r.score;
    pct.className = `rec-pct ${pctClass(p)}`;
    pct.textContent = `${Math.round(p * 100)}%`;
    const sub = document.createElement("small");
    sub.textContent = "est.";
    pct.appendChild(sub);

    const reason = document.createElement("span");
    reason.className = "rec-reason";
    reason.textContent = buildReason(r);

    btn.append(rank, main, pct, reason);
    btn.addEventListener("click", () => selectHero(r.hero));
    li.appendChild(btn);
    list.appendChild(li);
  });

  if (recs.length > REC_SHORT) {
    more.hidden = false;
    more.textContent = ui.showAll ? "Show fewer" : `Show ${recs.length - REC_SHORT} more`;
  }
}

function sortSlugs(slugs) {
  const byName = (a, b) => heroLabel(a).localeCompare(heroLabel(b), "en");
  if (ui.sort === "tier") {
    return [...slugs].sort((a, b) => {
      const ta = TIER_ORDER[heroTier(a)] ?? 9;
      const tb = TIER_ORDER[heroTier(b)] ?? 9;
      if (ta !== tb) return ta - tb;
      const ba = TIER_LIST[a]?.bt ?? 0;
      const bb = TIER_LIST[b]?.bt ?? 0;
      return bb - ba || byName(a, b);
    });
  }
  return [...slugs].sort(byName);
}

function renderHeroGrid() {
  const grid = $("#hero-grid");
  grid.replaceChildren();
  $("#grid-panel").hidden = isDone();
  if (isDone()) return;

  const actor = activePlayer();
  const titles = isDraftPhase()
    ? actor === "me"
      ? "Tap your pick"
      : "Tap opponent's pick"
    : actor === "me"
      ? "Tap your ban"
      : "Tap opponent's ban";
  $("#grid-title").textContent = titles;

  document.querySelectorAll(".chip-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.sort === ui.sort);
  });

  const q = $("#search").value.trim().toLowerCase();
  const pool = sortSlugs(currentPool()).filter(
    (s) => !q || heroLabel(s).toLowerCase().includes(q)
  );

  if (!pool.length) {
    const p = document.createElement("p");
    p.className = "grid-empty";
    p.textContent = q ? "No fighter matches your search." : "Nothing to choose.";
    grid.appendChild(p);
    return;
  }

  for (const slug of pool) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "hero-btn";
    if (NEW_FIGHTERS.has(slug)) btn.classList.add("is-new");
    btn.appendChild(tierBadge(heroTier(slug)));
    const name = document.createElement("span");
    name.textContent = heroLabel(slug);
    btn.appendChild(name);
    btn.addEventListener("click", () => selectHero(slug, { fromGrid: true }));
    grid.appendChild(btn);
  }
}

function renderPoolTab() {
  const list = $("#pool-list");
  if (!list) return;
  list.replaceChildren();

  const excluded = getExcluded();
  const q = ($("#pool-search")?.value || "").trim().toLowerCase();
  const sorted = [...allHeroSlugs()].sort((a, b) =>
    heroLabel(a).localeCompare(heroLabel(b), "en")
  );

  for (const slug of sorted) {
    if (q && !heroLabel(slug).toLowerCase().includes(q)) continue;
    const label = document.createElement("label");
    label.className = "pool-row";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = isExcluded(slug);
    cb.addEventListener("change", () => {
      setExcluded(slug, cb.checked);
      renderPoolCount();
      render();
    });
    const name = document.createElement("span");
    name.className = "pool-name";
    name.textContent = heroLabel(slug);
    label.append(cb, tierBadge(heroTier(slug)), name);
    list.appendChild(label);
  }
  renderPoolCount(excluded);
}

function renderPoolCount(excluded = getExcluded()) {
  const summary = `${excluded.size} excluded · ${activePoolSlugs().length} of ${allHeroSlugs().length} in pool`;
  $("#pool-count").textContent = summary;
  $("#pool-tab-count").textContent = summary;
}

function render() {
  renderSetup();
  renderTeams();
  renderRecommendations();
  renderHeroGrid();
  renderTopbar();
}

/* ---------------- Events ---------------- */

function bindTabs() {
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

  $("#pool-search").addEventListener("input", renderPoolTab);
}

function bindUi() {
  $("#btn-reset").addEventListener("click", () => {
    if (confirm("Reset the whole draft?")) resetAll();
  });

  $("#btn-undo").addEventListener("click", undo);

  $("#btn-more").addEventListener("click", () => {
    ui.showAll = !ui.showAll;
    renderRecommendations();
  });

  document.querySelectorAll(".seg").forEach((b) => {
    b.addEventListener("click", () => {
      if (b.dataset.leader === state.leader) return;
      state.leader = b.dataset.leader;
      draftOrder = draftTurnOrder(state.leader);
      resetAll();
    });
  });

  document.querySelectorAll(".chip-btn").forEach((b) => {
    b.addEventListener("click", () => {
      ui.sort = b.dataset.sort;
      save();
      renderHeroGrid();
    });
  });

  $("#search").addEventListener("input", renderHeroGrid);
  $("#search").addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    const first = $("#hero-grid .hero-btn");
    if (first) first.click();
  });

  window.addEventListener("resize", renderTopbar);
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
    const data = await loadMatchupData();
    HERO_NAMES = data.heroes;
    MATCHUPS = data.matchups;
    MATCHUP_PLAYS = data.plays || {};
    HERO_STATS = data.heroStats || {};
    TIER_LIST = data.tierList || {};
  } catch (err) {
    $("#phase-label").textContent = `Failed to load data: ${err.message}`;
    return;
  }

  loadExcluded();
  load();
  if (!state.leader) state.leader = "me";
  draftOrder = draftTurnOrder(state.leader);
  bindTabs();
  bindUi();
  renderPoolTab();
  render();
  loadUpdatedDate();
}

init();

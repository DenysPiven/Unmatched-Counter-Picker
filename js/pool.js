const EXCLUDED_KEY = "unmatched-excluded-v3";
const EXCLUDED_MAPS_KEY = "unmatched-excluded-maps-v1";

/** Default excluded fighters — change on Excluded tab. */
export const DEFAULT_EXCLUDED = [
  "sherlock-holmes",
  "elektra",
  "doctor-strange",
  "deadpool",
  "buffy",
  "angel",
  "spike",
  "willow",
];

let excluded = new Set();
let excludedMaps = new Set();

function read(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* ignore */
  }
}

export function loadExcluded() {
  const saved = read(EXCLUDED_KEY);
  excluded = new Set(Array.isArray(saved) ? saved : DEFAULT_EXCLUDED);
  if (!saved) saveExcluded();
  const maps = read(EXCLUDED_MAPS_KEY);
  excludedMaps = new Set(Array.isArray(maps) ? maps : []);
}

export function saveExcluded() {
  write(EXCLUDED_KEY, [...excluded]);
}

export function isExcluded(slug) {
  return excluded.has(slug);
}

export function getExcluded() {
  return new Set(excluded);
}

export function setExcluded(slug, value) {
  if (value) excluded.add(slug);
  else excluded.delete(slug);
  saveExcluded();
}

export function resetExcludedToDefault() {
  excluded = new Set(DEFAULT_EXCLUDED);
  saveExcluded();
}

export function clearExcluded() {
  excluded = new Set();
  saveExcluded();
}

export function isMapExcluded(name) {
  return excludedMaps.has(name);
}

export function getExcludedMaps() {
  return new Set(excludedMaps);
}

export function setMapExcluded(name, value) {
  if (value) excludedMaps.add(name);
  else excludedMaps.delete(name);
  write(EXCLUDED_MAPS_KEY, [...excludedMaps]);
}

export function clearExcludedMaps() {
  excludedMaps = new Set();
  write(EXCLUDED_MAPS_KEY, []);
}

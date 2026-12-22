import { MODULE_ID, getSetting } from "./config.js";
import { planReorder } from "./turn-order.js";

const L = (key) => game.i18n.localize(key);
const LF = (key, data) => game.i18n.format(key, data);

const HP_PATH = "attributes.hp";
const ROW = ".combatant[data-combatant-id]";
const SVG_NS = "http://www.w3.org/2000/svg";

/* -------------------------------------------------- */
/*  Health: who may see it, and how much is left       */
/* -------------------------------------------------- */

function isFriendly(combatant) {
  return combatant.token?.disposition === CONST.TOKEN_DISPOSITIONS.FRIENDLY;
}

// Follow the token's own bar settings, but only if one of its bars really shows HP
function tokenShowsHealth(combatant) {
  const token = combatant.token;
  if (!token) return false;
  if (![token.bar1?.attribute, token.bar2?.attribute].includes(HP_PATH)) return false;
  const { HOVER, ALWAYS } = CONST.TOKEN_DISPLAY_MODES;
  return [HOVER, ALWAYS].includes(token.displayBars);
}

function canSeeHealth(combatant) {
  if (game.user.isGM) return true;
  const mode = getSetting("trackerHealthVisibility");
  if (mode === "gm") return false;
  if (mode === "all" || combatant.isOwner) return true;
  if (mode === "allies") return isFriendly(combatant);
  if (mode === "token") return tokenShowsHealth(combatant);
  return false;
}

function readHealth(actor) {
  const hp = actor?.system?.attributes?.hp;
  if (!hp) return null;
  const max = hp.effectiveMax ?? ((hp.max ?? 0) + (hp.tempmax ?? 0));
  if (!(max > 0)) return null;
  const value = hp.value ?? 0;
  const temp = hp.temp ?? 0;
  return {
    value, max, temp,
    pct: Math.clamp((value / max) * 100, 0, 100),
    tempPct: Math.clamp((temp / max) * 100, 0, 100),
  };
}

function healthLevel(pct) {
  if (pct <= 0) return "down";
  if (pct <= 25) return "critical";
  if (pct <= 50) return "bloodied";
  return "healthy";
}

/* -------------------------------------------------- */
/*  Health: drawing                                    */
/* -------------------------------------------------- */

function buildBar({ pct, tempPct }) {
  const el = document.createElement("div");
  for (const [name, width] of [["fill", pct], ["temp", tempPct]]) {
    const part = document.createElement("span");
    part.className = `rcr-health-${name}`;
    part.style.width = `${width}%`;
    el.append(part);
  }
  return el;
}

// An outline that drains around the portrait. pathLength lets the dashes be plain percentages.
function buildFrame({ pct, tempPct }) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 48 48");
  const outline = (name, inset, length) => {
    if (length <= 0) return;
    const rect = document.createElementNS(SVG_NS, "rect");
    const size = 48 - inset * 2;
    const attrs = { x: inset, y: inset, width: size, height: size, rx: 4, pathLength: 100 };
    for (const [key, value] of Object.entries(attrs)) rect.setAttribute(key, value);
    rect.setAttribute("stroke-dasharray", `${length} 100`);
    rect.classList.add(`rcr-health-${name}`);
    svg.append(rect);
  };
  outline("track", 1.5, 100);
  outline("fill", 1.5, pct);
  outline("temp", 4.5, tempPct);
  return svg;
}

function drawHealth(row, combatant) {
  row.querySelector(".rcr-health")?.remove();

  const style = getSetting("trackerHealthStyle");
  if (style === "off" || !canSeeHealth(combatant)) return;
  const health = readHealth(combatant.actor);
  const img = row.querySelector(".token-image");
  if (!health || !img) return;

  let portrait = img.closest(".rcr-portrait");
  if (!portrait) {
    portrait = document.createElement("div");
    portrait.className = "rcr-portrait";
    img.replaceWith(portrait);
    portrait.append(img);
  }

  const el = style === "frame" ? buildFrame(health) : buildBar(health);
  el.classList.add("rcr-health", `rcr-health-${style}`, `rcr-${healthLevel(health.pct)}`);
  portrait.append(el);

  // Exact numbers only for people who could read them off the sheet anyway
  if (combatant.actor.testUserPermission(game.user, "OBSERVER")) {
    portrait.dataset.tooltip = LF(health.temp ? "RCR.Tracker.HealthTemp" : "RCR.Tracker.Health", health);
  }
}

/* -------------------------------------------------- */
/*  Health: quick edit                                 */
/* -------------------------------------------------- */

function drawHealthInput(row, combatant) {
  let input = row.querySelector(".rcr-hp-input");
  const health = readHealth(combatant.actor);

  if (!getSetting("enableTrackerHpEdit") || !combatant.isOwner || !health) {
    input?.remove();
    return;
  }

  if (!input) {
    input = document.createElement("input");
    input.type = "text";
    input.className = "rcr-hp-input";
    input.autocomplete = "off";
    input.setAttribute("aria-label", LF("RCR.Tracker.EditHealth", { name: combatant.name }));
    const controls = row.querySelector(".combatant-controls");
    const effects = controls?.querySelector(".token-effects");
    if (effects) effects.before(input);
    else controls?.append(input);
  }

  // Don't wipe what someone is halfway through typing
  if (input !== document.activeElement) input.value = health.value;
}

async function onHealthInput(app, input) {
  const id = input.closest(ROW)?.dataset.combatantId;
  const actor = app.viewed?.combatants.get(id)?.actor;
  const health = readHealth(actor);
  if (!health) return;

  const match = input.value.replace(/\s/g, "").match(/^(=|\+|-)?(\d+)$/);
  if (match) {
    const [, sign, digits] = match;
    const amount = Number(digits);
    if (sign === "+" || sign === "-") {
      // The system's own damage path, so temp HP and other modules' damage hooks are respected
      await actor.modifyTokenAttribute(HP_PATH, sign === "-" ? -amount : amount, true, true);
    } else {
      await actor.update({ [`system.${HP_PATH}.value`]: Math.min(amount, health.max) });
    }
  }
  input.value = readHealth(actor)?.value ?? "";
}

/* -------------------------------------------------- */
/*  Initiative: hide scores and turn order             */
/* -------------------------------------------------- */

const REVEALED = "revealedTurns";

function isInitiativeHidden(combatant) {
  const mode = getSetting("hideTrackerInitiative");
  if (mode === "off" || game.user.isGM || combatant.isOwner) return false;

  const disposition = combatant.token?.disposition ?? CONST.TOKEN_DISPOSITIONS.NEUTRAL;
  const { FRIENDLY, NEUTRAL } = CONST.TOKEN_DISPOSITIONS;
  return disposition < (mode === "enemies" ? NEUTRAL : FRIENDLY);
}

function hideScore(row) {
  const mark = document.createElement("span");
  mark.className = "rcr-initiative-hidden";
  mark.textContent = "?";
  mark.dataset.tooltip = L("RCR.Tracker.InitiativeHidden");
  row.querySelector(".token-initiative")?.replaceChildren(mark);
}

// Creatures that haven't acted are pulled out of the turn order and listed alphabetically,
// so their place in the list gives nothing away. dnd5e groups move and reveal as one.
function concealOrder(root, combat) {
  root.querySelector(".rcr-unrevealed")?.remove();
  const list = root.querySelector(".combat-tracker");
  if (!list) return;

  const revealed = combat.getFlag(MODULE_ID, REVEALED) ?? {};
  const hasActed = (c) => revealed[c.id] || (combat.started && c.id === combat.combatant?.id);
  const waiting = Array.from(list.children).filter((el) => {
    if (!el.matches(".combatant")) return false;
    const members = rowIds(el).map((id) => combat.combatants.get(id)).filter(Boolean);
    return members.length && members.every((c) => isInitiativeHidden(c) && !hasActed(c));
  });
  if (!waiting.length) return;

  const nameOf = (el) => el.querySelector(".name")?.textContent.trim() ?? "";
  waiting.sort((a, b) => nameOf(a).localeCompare(nameOf(b), game.i18n.lang));
  const heading = document.createElement("li");
  heading.className = "rcr-unrevealed";
  heading.textContent = L("RCR.Tracker.NotYetActed");
  list.append(heading, ...waiting);
}

// One GM records who has acted. It lives on the combat rather than the combatant because
// updating a combatant also saves the current turn, which could undo a quick "next turn".
export async function onTurnReveal(combat, changes) {
  if (!game.user.isActiveGM || getSetting("hideTrackerInitiative") === "off") return;
  const revealed = combat.getFlag(MODULE_ID, REVEALED) ?? {};

  // Resetting initiative makes the order unknown again
  if ("combatants" in changes && combat.combatants.every((c) => c.initiative === null)) {
    const ids = Object.keys(revealed).filter((id) => revealed[id]);
    if (ids.length) await combat.setFlag(MODULE_ID, REVEALED, Object.fromEntries(ids.map((id) => [id, false])));
    return;
  }

  if (!("turn" in changes) && !("round" in changes)) return;
  if (!combat.started) return;
  // The turn that just ended counts too, in case it began before a reset or before this was on
  const seen = [combat.combatant?.id, combat.previous?.round ? combat.previous.combatantId : null]
    .filter((id) => combat.combatants.has(id) && !revealed[id]);
  if (seen.length) await combat.setFlag(MODULE_ID, REVEALED, Object.fromEntries(seen.map((id) => [id, true])));
}

/* -------------------------------------------------- */
/*  Initiative: ignore text that isn't a number        */
/* -------------------------------------------------- */

// Foundry tries to save whatever is typed here and throws an error if it isn't a number
function rejectBadInitiative(event) {
  const input = event.target;
  if (!input.matches?.(".initiative-input")) return;
  if (Number.isFinite(Number(input.value.replace(/^=/, "")))) return;
  event.stopPropagation();
  input.value = input.defaultValue;
}

/* -------------------------------------------------- */
/*  Initiative: drag to reorder                        */
/* -------------------------------------------------- */

const DRAG_TYPE = `application/x-${MODULE_ID}`;
let dragged = null;

const canReorder = () => game.user.isGM && getSetting("trackerReorder") !== "off";

const rowIds = (row) => (row.dataset.combatantId
  ? [row.dataset.combatantId]
  : Array.from(row.querySelectorAll(ROW), (el) => el.dataset.combatantId));

function clearDropMarks(root) {
  for (const el of root.querySelectorAll(".rcr-drop-before, .rcr-drop-after")) {
    el.classList.remove("rcr-drop-before", "rcr-drop-after");
  }
}

// dnd5e shows matching creatures as one group, so a drop lands beside the whole group
// unless a member is being moved around inside its own group.
function findDrop(event) {
  if (!dragged || !event.dataTransfer?.types.includes(DRAG_TYPE)) return null;
  let row = event.target.closest?.(".combatant");
  if (!row) return null;

  const group = row.closest(".combatant-group");
  if (group && row !== group && !rowIds(group).includes(dragged.ids[0])) row = group;

  const ids = rowIds(row);
  if (!ids.length || ids.some((id) => dragged.ids.includes(id))) return null;
  const { top, height } = row.getBoundingClientRect();
  return { row, ids, after: event.clientY > top + height / 2 };
}

function onDragStart(app, event) {
  const row = event.target;
  if (!canReorder() || !(row instanceof HTMLElement) || !row.matches(".combatant")) return;
  // Selecting text in an initiative or HP box is not a drag
  const focused = document.activeElement;
  if (focused?.matches("input") && row.contains(focused)) return event.preventDefault();

  dragged = { combatId: app.viewed?.id, ids: rowIds(row) };
  event.dataTransfer.setData(DRAG_TYPE, "");
  event.dataTransfer.effectAllowed = "move";
  row.classList.add("rcr-dragging");
}

function onDragOver(app, event) {
  const drop = findDrop(event);
  clearDropMarks(app.element);
  if (!drop) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "move";
  drop.row.classList.add(drop.after ? "rcr-drop-after" : "rcr-drop-before");
}

async function onDrop(app, event) {
  const drop = findDrop(event);
  clearDropMarks(app.element);
  const source = dragged;
  const combat = app.viewed;
  if (!drop || !combat || combat.id !== source.combatId || !canReorder()) return;
  event.preventDefault();
  event.stopPropagation();
  dragged = null;

  const order = combat.turns.map((c) => ({ id: c.id, initiative: c.initiative ?? null }));
  const targets = order.filter((c) => drop.ids.includes(c.id));
  const target = drop.after ? targets.at(-1) : targets[0];
  if (!target) return;

  const updates = planReorder(order, source.ids, target.id, {
    after: drop.after,
    wholeNumbers: getSetting("trackerReorder") === "whole",
  });
  // Core keeps the active combatant's turn when initiative changes
  if (updates.length) await combat.updateEmbeddedDocuments("Combatant", updates);
}

function onDragEnd(app) {
  dragged = null;
  clearDropMarks(app.element);
  app.element.querySelector(".rcr-dragging")?.classList.remove("rcr-dragging");
}

/* -------------------------------------------------- */
/*  Hooks                                              */
/* -------------------------------------------------- */

// The tracker's root element outlives its rows, so listeners are attached once per window
const bound = new WeakSet();

function bindListeners(app) {
  const root = app.element;
  if (!root || bound.has(root)) return;
  bound.add(root);
  root.addEventListener("change", rejectBadInitiative, { capture: true });
  root.addEventListener("change", (event) => {
    if (event.target.matches?.(".rcr-hp-input")) onHealthInput(app, event.target);
  });
  root.addEventListener("dragstart", (event) => onDragStart(app, event));
  root.addEventListener("dragover", (event) => onDragOver(app, event));
  root.addEventListener("drop", (event) => onDrop(app, event));
  root.addEventListener("dragend", () => onDragEnd(app));
}

export function onRenderCombatTracker(app) {
  const combat = app.viewed;
  if (!app.element || !combat) return;
  bindListeners(app);

  for (const row of app.element.querySelectorAll(ROW)) {
    const combatant = combat.combatants.get(row.dataset.combatantId);
    if (!combatant) continue;
    drawHealth(row, combatant);
    drawHealthInput(row, combatant);
    if (isInitiativeHidden(combatant)) hideScore(row);
  }
  concealOrder(app.element, combat);

  if (canReorder()) {
    for (const row of app.element.querySelectorAll(".combatant")) {
      row.draggable = true;
      for (const img of row.querySelectorAll("img")) img.draggable = false;
    }
  }
}

// HP changes only touch the affected rows instead of re-rendering the tracker
export function onActorUpdate(actor, changes) {
  if (!foundry.utils.hasProperty(changes, "system")) return;
  for (const app of [ui.combat, ui.combat?.popout]) {
    if (!app?.element || !app.viewed) continue;
    for (const combatant of app.viewed.combatants) {
      if (combatant.actor?.uuid !== actor.uuid) continue;
      const row = app.element.querySelector(`.combatant[data-combatant-id="${combatant.id}"]`);
      if (!row) continue;
      drawHealth(row, combatant);
      drawHealthInput(row, combatant);
    }
  }
}

// Bar visibility and disposition decide what players may see
export function onTokenUpdate(token, changes) {
  if (!["displayBars", "bar1", "bar2", "disposition"].some((key) => key in changes)) return;
  if (ui.combat?.viewed?.combatants.some((c) => c.tokenId === token.id)) ui.combat.render();
}

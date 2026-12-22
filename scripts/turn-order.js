/**
 * Work out the initiative changes needed to drop combatants into a new place in the turn order.
 * Pure function: no Foundry globals, returns only the combatants whose initiative has to change.
 *
 * @param {{id: string, initiative: number|null}[]} order  Current turn order, highest first, unrolled last.
 * @param {string[]} movedIds                              Combatants being moved, treated as one block.
 * @param {string} targetId                                Combatant they are dropped next to.
 * @param {object} [options]
 * @param {boolean} [options.after=false]                  Drop after the target instead of before it.
 * @param {boolean} [options.wholeNumbers=true]            Resolve ties by pushing others up in whole steps.
 *                                                         Otherwise ties are split with decimals.
 * @returns {{_id: string, initiative: number}[]}
 */
export function planReorder(order, movedIds, targetId, { after = false, wholeNumbers = true } = {}) {
  const moving = new Set(movedIds);
  if (!moving.size || moving.has(targetId)) return [];

  const rest = order.filter((c) => !moving.has(c.id));
  const targetIndex = rest.findIndex((c) => c.id === targetId);
  if (targetIndex < 0) return [];
  const index = targetIndex + (after ? 1 : 0);

  // Dropped back where it already was
  const block = order.filter((c) => moving.has(c.id));
  const next = [...rest.slice(0, index), ...block, ...rest.slice(index)];
  if (next.every((c, i) => c.id === order[i].id) && block.every((c) => c.initiative !== null)) return [];

  const above = rest[index - 1]?.initiative ?? null;
  const below = rest[index]?.initiative ?? null;

  // There is no order to slot into among combatants who haven't rolled
  if (above === null && (index > 0 || below === null)) return [];

  const changes = new Map();
  const place = (value) => block.forEach((c) => changes.set(c.id, value));

  if (below === null) {
    place(Math.ceil(above) - 1);
  } else {
    const step = Math.floor(below) + 1;
    if (above === null || step < above) {
      place(step);
    } else if (wholeNumbers) {
      // Push combatants ahead upwards only as far as needed. Anyone sharing a score keeps
      // sharing it, so dnd5e's groups stay together.
      place(step);
      let taken = step;
      for (let i = index - 1; i >= 0 && rest[i].initiative <= taken;) {
        const score = rest[i].initiative;
        taken += 1;
        for (; i >= 0 && rest[i].initiative === score; i--) changes.set(rest[i].id, taken);
      }
    } else {
      // Fit the block, then anyone tied ahead of it, into the gap up to the next score
      const tied = [];
      let i = index - 1;
      for (; i >= 0 && rest[i].initiative === below; i--) tied.push(rest[i]);
      const ceiling = Math.min(rest[i]?.initiative ?? Infinity, below + 1);
      const gap = (ceiling - below) / (tied.length ? 3 : 2);
      place(below + gap);
      tied.forEach((c) => changes.set(c.id, below + gap * 2));
    }
  }

  return order
    .filter((c) => changes.has(c.id) && changes.get(c.id) !== c.initiative)
    .map((c) => ({ _id: c.id, initiative: changes.get(c.id) }));
}

/* Multi-step class-switch & exam-skip growth optimizer (成长规划). No DOM.
   Given a character's recovered seed, stat priority tiers, unlocked classes, and skip budget,
   finds an optimal sequence of class switches and exam skips over a target level range. */
window.RiggingOptimizer = (() => {
  const model = window.RiggingModel;
  const actions = window.RiggingActions;
  const seed = window.RiggingSeed;
  const UNCAPPED = 32767;
  const MAX_SKIPS_LIMIT = 15;
  const BEAM_WIDTH = 96;

  function rideForClass(state, itemId, profession, part3) {
    const kind = actions.rideKind(state, profession, itemId, part3);
    if (!kind) return null;
    const stored = actions.storedRide(state, itemId, kind);
    return actions.usableRide(state, stored, kind, itemId, part3);
  }

  /* Candidate classes for a character over the planned range.
     Unlocked pool: already-unlocked classes (base class always included) + current starting class.
     Locked pool: game-allowed non-unlocked classes up to tierCap (and filtered by lockedPool if given). */
  function candidateClasses(state, item, c, stats, range, { tierCap = 5, includeLocked = false, lockedPool = null } = {}) {
    const slice = stats.levels.filter(entry => entry.level >= range.from && entry.level <= range.to);
    if (!slice.length) return { unlocked: [], locked: [], allLocked: [] };
    const anyPart3 = slice.some(entry => entry.row.part3 === true);
    const startProfession = slice[0].row.profession;
    const unlockedSet = new Set();
    const unlocked = [];
    const allLocked = [];
    for (const name of window.PROFESSIONS.names) {
      if (!actions.classAllowed(state, item.id, name, anyPart3)) continue;
      if (actions.classUnlocked(item, name) || name === startProfession) {
        unlockedSet.add(name);
        unlocked.push(name);
      } else if (seed.classTier(name) <= tierCap) {
        allLocked.push(name);
      }
    }
    if (!unlocked.length && startProfession) {
      unlockedSet.add(startProfession);
      unlocked.push(startProfession);
    }
    const filter = lockedPool instanceof Set ? lockedPool : Array.isArray(lockedPool) ? new Set(lockedPool) : null;
    const locked = includeLocked ? allLocked.filter(name => !filter || filter.has(name)) : [];
    return { unlocked, locked, allLocked };
  }

  function addVec(a, b) {
    const out = new Array(a.length);
    for (let i = 0; i < a.length; i++) out[i] = a[i] + b[i];
    return out;
  }

  function insertSorted(arr, value) {
    const next = new Array(arr.length + 1);
    let i = 0;
    while (i < arr.length && arr[i] <= value) { next[i] = arr[i]; i++; }
    next[i] = value;
    while (i < arr.length) { next[i + 1] = arr[i]; i++; }
    return next;
  }

  // Higher examMinimum is better for burn skips (easier to fail); lower examMinimum is better for unlocks (easier to pass).
  function examQuality(skipExams, unlockCount) {
    if (!skipExams || !skipExams.length) return 0;
    const u = Math.min(unlockCount, skipExams.length);
    let score = 0;
    for (let i = 0; i < u; i++) score -= skipExams[i];
    for (let i = u; i < skipExams.length; i++) score += skipExams[i];
    return score;
  }

  function examSum(skipExams) {
    let sum = 0;
    if (skipExams) for (let i = 0; i < skipExams.length; i++) sum += skipExams[i];
    return sum;
  }

  function compareCore(a, b) {
    const cmp = model.comparePriority(a.vec, b.vec);
    if (cmp !== 0) return cmp;
    if (a.skips !== b.skips) return b.skips - a.skips;
    return b.switches - a.switches;
  }

  function compareState(a, b, unlockCount = 0) {
    const core = compareCore(a, b);
    if (core !== 0) return core;
    return examQuality(a.skipExams, unlockCount) - examQuality(b.skipExams, unlockCount);
  }

  function totalPoints(gains) {
    let sum = 0;
    for (let i = 0; i < gains.length; i++) sum += gains[i];
    return sum;
  }

  /* Post-pass: assign each newly unlocked locked class to an unassigned skip step strictly before
     its first use while preserving Hall's feasibility for all remaining unlocks.
     Normal exams are assigned first to the lowest feasible examMinimum; 100%-only exams next to the
     lowest remaining feasible examMinimum, leaving the highest examMinimum steps for burn skips. */
  function assignUnlockSkips(steps, state, itemId) {
    const firstUse = new Map();
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      if (step.type === 'level' && step.isLocked && !firstUse.has(step.profession)) {
        firstUse.set(step.profession, { index: i, profession: step.profession, part3: step.part3 });
      }
    }
    const details = window.EXAM_DETAILS?.classes || {};
    const unlocks = [...firstUse.values()]
      .map(u => ({ ...u, only100: Boolean(details[u.profession]?.o) }))
      .sort((a, b) => a.index - b.index);
    if (!unlocks.length) return;

    const allSkips = [];
    for (let i = 0; i < steps.length; i++) if (steps[i].type === 'skip') allSkips.push(i);
    const usedSkips = new Set();
    const assigned = new Set();

    // Check Hall's prefix condition for all still-unassigned unlocks if `candidateSkip` is used by `target`.
    const feasibleAfter = (target, candidateSkip) => {
      const remUnlocks = unlocks.filter(u => u !== target && !assigned.has(u));
      const remSkips = allSkips.filter(s => s !== candidateSkip && !usedSkips.has(s));
      let sIdx = 0;
      for (let i = 0; i < remUnlocks.length; i++) {
        while (sIdx < remSkips.length && remSkips[sIdx] < remUnlocks[i].index) sIdx++;
        if (sIdx < i + 1) return false;
      }
      return true;
    };

    const ordered = [
      ...unlocks.filter(u => !u.only100),
      ...unlocks.filter(u => u.only100),
    ];
    for (const target of ordered) {
      let chosen = -1;
      for (const s of allSkips) {
        if (s >= target.index || usedSkips.has(s)) continue;
        if (!feasibleAfter(target, s)) continue;
        if (chosen < 0) { chosen = s; continue; }
        const curr = steps[s].examMinimum, best = steps[chosen].examMinimum;
        if (curr < best || (curr === best && s > chosen)) chosen = s;
      }
      if (chosen >= 0) {
        usedSkips.add(chosen);
        assigned.add(target);
        steps[chosen].unlockProfession = target.profession;
        steps[chosen].unlockRide = rideForClass(state, itemId, target.profession, steps[chosen].part3);
        steps[chosen].examOnly100 = target.only100;
      }
    }
  }

  async function optimize({ state, item, c, stats, range, maxSkips = 3, includeLocked = false, lockedPool = null, tierCap = 5, onProgress = null }) {
    if (!seed.ready() || !item?.seed || !stats?.levels?.length) return null;
    const internals = seed.internals;
    const personId = internals.personId(c);
    if (!personId) return null;
    const person = internals.game.persons[personId];
    const slice = stats.levels.filter(entry => entry.level >= range.from && entry.level <= range.to);
    if (!slice.length) return null;

    const L = slice.length;
    const priority = item.statPriority;
    const { count: vecLen } = model.priorityTierMap(priority);
    const zeroVec = new Array(vecLen).fill(0);

    // Baseline: current forecast over [range.from, range.to].
    const baselineTotals = model.stats.map(() => 0);
    for (const entry of slice) entry.row.gains.forEach((v, i) => { baselineTotals[i] += v; });
    const baselineVec = model.priorityVector(baselineTotals, priority);

    const startEntry = slice[0];
    const startQueueIndex = startEntry.queueIndex;
    const baseLevel = startEntry.row.level;
    const startProfession = startEntry.row.profession;

    const { unlocked, locked, allLocked } = candidateClasses(state, item, c, stats, range, { tierCap, includeLocked, lockedPool });
    if (!unlocked.length) return null;
    // Zero-locked-class guard: if no locked exam classes remain at <= tierCap (or unit is fixed-class),
    // no exam can be attempted to skip a level-up.
    const canSkip = allLocked.length > 0;
    const K = canSkip ? Math.max(0, Math.min(MAX_SKIPS_LIMIT, Math.floor(Number(maxSkips) || 0))) : 0;

    // Precompute consecutive RNG seeds and minimum exam pass rates for L + K steps.
    const totalSteps = L + K;
    const seeds = new Array(totalSteps);
    const examMins = new Array(totalSteps);
    let curSeed = startEntry.row.seed;
    for (let t = 0; t < totalSteps; t++) {
      seeds[t] = curSeed;
      examMins[t] = internals.simulateExam(curSeed, 100).minimumProbability;
      curSeed = internals.advance(curSeed);
    }

    // Precompute level-up gains and priority vectors for every candidate class at every (l, k).
    const allNames = [...unlocked, ...locked];
    const unlockedCount = unlocked.length;
    const rawC = allNames.length;
    const classMeta = allNames.map((name, idx) => ({
      name,
      isLocked: idx >= unlockedCount,
      jobId: internals.jobOf(name),
    }));

    // sim[cls][l][k] = { gains, stats, plus2, ride, pvec } or null if class disallowed at level l.
    const sim = Array.from({ length: rawC }, () => Array.from({ length: L }, () => new Array(K + 1).fill(null)));
    const room = new Array(9).fill(UNCAPPED);
    let lastYield = Date.now();
    for (let ci = 0; ci < rawC; ci++) {
      const meta = classMeta[ci];
      if (!meta.jobId) continue;
      for (let l = 0; l < L; l++) {
        const part3 = slice[l].row.part3 === true;
        if (!actions.classAllowed(state, item.id, meta.name, part3)) continue;
        const ride = rideForClass(state, item.id, meta.name, part3);
        const { growth, guarantee } = internals.computeGrowth(state, item.id, { person, jobId: meta.jobId, level: baseLevel + l, part3, ride });
        const event = { kind: 'level', growth, guarantee, room, advanceBefore: 0 };
        for (let k = 0; k <= K; k++) {
          const result = internals.simulateLevel(seeds[l + k], event);
          const raised = internals.statsOf(result.gains);
          const gains = model.stats.map(stat => raised.plus2.includes(stat) ? 2 : raised.stats.includes(stat) ? 1 : 0);
          sim[ci][l][k] = { gains, stats: raised.stats, plus2: raised.plus2, ride, pvec: model.priorityVector(gains, priority) };
        }
      }
      if (Date.now() - lastYield > 14) {
        onProgress?.({ ratio: 0.4 * ((ci + 1) / rawC) });
        await new Promise(resolve => setTimeout(resolve));
        lastYield = Date.now();
      }
    }

    // Lossless dominance pruning: drop any locked class that a single unlocked class beats or ties at every (l, k).
    const activeLockedIndices = [];
    for (let ci = unlockedCount; ci < rawC; ci++) {
      let dominated = false;
      for (let ui = 0; ui < unlockedCount; ui++) {
        let coversAll = true;
        for (let l = 0; l < L && coversAll; l++) {
          for (let k = 0; k <= K; k++) {
            const lockedCell = sim[ci][l][k];
            if (!lockedCell) continue;
            const unlockedCell = sim[ui][l][k];
            if (!unlockedCell || model.comparePriority(unlockedCell.pvec, lockedCell.pvec) < 0) {
              coversAll = false;
              break;
            }
          }
        }
        if (coversAll) { dominated = true; break; }
      }
      if (!dominated) activeLockedIndices.push(ci);
    }

    const startClassIdx = Math.max(0, unlocked.indexOf(startProfession));
    let bestTerminal = null;
    let bestTerminalUnlockCount = 0;

    if (!activeLockedIndices.length || K === 0) {
      // Exact O(L * K * |U|) DP for unlocked-only mode. Every skip is a burn skip, so ties prefer higher examMinimum.
      const U = unlockedCount;
      // dp[l][k][cls] = { vec, skips, switches, skipExams, cls, prev, action }
      const dp = Array.from({ length: L + 1 }, () => Array.from({ length: K + 1 }, () => new Array(U).fill(null)));
      dp[0][0][startClassIdx] = { vec: zeroVec, skips: 0, switches: 0, skipExams: [], cls: startClassIdx, prev: null, action: null };

      for (let l = 0; l <= L; l++) {
        for (let k = 0; k <= K; k++) {
          const row = dp[l][k];
          // Skip transition from (l, k) -> (l, k+1) (only before completing all L levels).
          if (l < L && k < K) {
            const nextSkipRow = dp[l][k + 1];
            const skipRate = examMins[l + k];
            for (let ci = 0; ci < U; ci++) {
              const cur = row[ci];
              if (!cur) continue;
              const cand = { vec: cur.vec, skips: k + 1, switches: cur.switches, skipExams: insertSorted(cur.skipExams, skipRate), cls: ci, prev: cur, action: { type: 'skip', l, k } };
              if (!nextSkipRow[ci] || compareState(cand, nextSkipRow[ci], 0) > 0) nextSkipRow[ci] = cand;
            }
          }
          if (l >= L) continue;
          // Find best and second-best predecessor class at (l, k) for O(1) class transitions.
          let best1 = null, best2 = null;
          for (let ci = 0; ci < U; ci++) {
            const cur = row[ci];
            if (!cur) continue;
            if (!best1 || compareState(cur, best1, 0) > 0) { best2 = best1; best1 = cur; }
            else if (!best2 || compareState(cur, best2, 0) > 0) { best2 = cur; }
          }
          if (!best1) continue;
          const nextLevelRow = dp[l + 1][k];
          for (let ci = 0; ci < U; ci++) {
            const cell = sim[ci][l][k];
            if (!cell) continue;
            const samePred = row[ci];
            const diffPred = best1.cls === ci ? best2 : best1;
            let chosen = null;
            if (samePred) {
              chosen = { vec: addVec(samePred.vec, cell.pvec), skips: k, switches: samePred.switches, skipExams: samePred.skipExams, cls: ci, prev: samePred, action: { type: 'level', l, k, cls: ci } };
            }
            if (diffPred) {
              const cand = { vec: addVec(diffPred.vec, cell.pvec), skips: k, switches: diffPred.switches + 1, skipExams: diffPred.skipExams, cls: ci, prev: diffPred, action: { type: 'level', l, k, cls: ci } };
              if (!chosen || compareState(cand, chosen, 0) > 0) chosen = cand;
            }
            if (chosen && (!nextLevelRow[ci] || compareState(chosen, nextLevelRow[ci], 0) > 0)) {
              nextLevelRow[ci] = chosen;
            }
          }
        }
      }
      for (let k = 0; k <= K; k++) {
        for (let ci = 0; ci < U; ci++) {
          const cur = dp[L][k][ci];
          if (cur && (!bestTerminal || compareState(cur, bestTerminal, 0) > 0)) {
            bestTerminal = cur;
            bestTerminalUnlockCount = 0;
          }
        }
      }
    } else {
      // Hall's-theorem Unlock-Slot DP for include-locked mode.
      // When unlockArr.length < k (unassigned skips could later become burns OR future unlocks),
      // each (unlockKey, cls) keeps up to 2 tied core-optimal nodes: bestForBurn (high examQuality)
      // and bestForUnlock (low examSum), so both burn skips and unlock skips get optimal examMinimums.
      const layers = Array.from({ length: L + 1 }, () => Array.from({ length: K + 1 }, () => new Map()));
      const insertState = (map, unlockKey, unlockArr, node) => {
        const uCount = unlockArr.length;
        const canUnlockMore = uCount < node.skips;
        let bucket = map.get(unlockKey);
        if (!bucket) {
          bucket = { unlockKey, unlockArr, best: node, byClass: new Map([[node.cls, [node]]]) };
          map.set(unlockKey, bucket);
          return;
        }
        if (compareState(node, bucket.best, uCount) > 0) bucket.best = node;
        const existing = bucket.byClass.get(node.cls);
        if (!existing) {
          bucket.byClass.set(node.cls, [node]);
          return;
        }
        const core = compareCore(node, existing[0]);
        if (core < 0) return;
        if (core > 0) {
          bucket.byClass.set(node.cls, [node]);
          return;
        }
        // Tied on (vec, skips, switches): keep best for current uCount, plus lowest examSum if more unlocks are possible.
        if (!canUnlockMore) {
          if (compareState(node, existing[0], uCount) > 0) existing[0] = node;
          return;
        }
        const pool = [...existing, node];
        let bestBurn = pool[0], bestUnlock = pool[0];
        for (let i = 1; i < pool.length; i++) {
          if (examQuality(pool[i].skipExams, uCount) > examQuality(bestBurn.skipExams, uCount)) bestBurn = pool[i];
          if (examSum(pool[i].skipExams) < examSum(bestUnlock.skipExams)) bestUnlock = pool[i];
        }
        bucket.byClass.set(node.cls, bestBurn === bestUnlock ? [bestBurn] : [bestBurn, bestUnlock]);
      };

      const pruneLayer = map => {
        if (map.size <= BEAM_WIDTH) return;
        // Keep the top buckets overall, while reserving at least a few slots for each unlock count |S|
        // so states with more remaining unlock capacity aren't prematurely evicted.
        const buckets = [...map.values()].sort((a, b) => compareState(b.best, a.best, b.unlockArr.length) || compareCore(b.best, a.best));
        const kept = new Map();
        const bySize = new Map();
        for (const bucket of buckets) {
          const sz = bucket.unlockArr.length;
          const count = bySize.get(sz) || 0;
          if (count < 8) {
            kept.set(bucket.unlockKey, bucket);
            bySize.set(sz, count + 1);
          }
        }
        for (const bucket of buckets) {
          if (kept.size >= BEAM_WIDTH) break;
          if (!kept.has(bucket.unlockKey)) kept.set(bucket.unlockKey, bucket);
        }
        map.clear();
        for (const [k, v] of kept) map.set(k, v);
      };

      const keyWith = (arr, added) => {
        const next = [];
        let inserted = false;
        for (let i = 0; i < arr.length; i++) {
          if (!inserted && added < arr[i]) { next.push(added); inserted = true; }
          next.push(arr[i]);
        }
        if (!inserted) next.push(added);
        return { arr: next, key: next.join(',') };
      };

      const rootNode = { vec: zeroVec, skips: 0, switches: 0, skipExams: [], cls: startClassIdx, prev: null, action: null };
      insertState(layers[0][0], '', [], rootNode);

      const U = unlockedCount;
      for (let l = 0; l <= L; l++) {
        for (let k = 0; k <= K; k++) {
          const map = layers[l][k];
          if (!map.size) continue;
          pruneLayer(map);
          for (const bucket of map.values()) {
            const { unlockKey, unlockArr, best, byClass } = bucket;
            const uCount = unlockArr.length;
            // Only keep class states within 1 switch of bucket.best's core score (others can never beat best).
            const liveNodes = [];
            for (const list of byClass.values()) {
              for (const node of list) {
                if (model.comparePriority(node.vec, best.vec) === 0 && node.switches <= best.switches + 1) {
                  liveNodes.push(node);
                }
              }
            }
            if (!liveNodes.length) liveNodes.push(best);

            // Skip transition (l, k) -> (l, k+1)
            if (l < L && k < K) {
              const skipMap = layers[l][k + 1];
              const skipRate = examMins[l + k];
              for (const node of liveNodes) {
                insertState(skipMap, unlockKey, unlockArr, {
                  vec: node.vec, skips: k + 1, switches: node.switches, skipExams: insertSorted(node.skipExams, skipRate), cls: node.cls,
                  prev: node, action: { type: 'skip', l, k }
                });
              }
            }
            if (l >= L) continue;

            // Track best burn-oriented and best unlock-oriented predecessors among liveNodes (plus second-best class for switch ties).
            const pickTop2 = cmp => {
              let b1 = null, b2 = null;
              for (const node of liveNodes) {
                if (!b1 || cmp(node, b1) > 0) {
                  if (b1 && b1.cls !== node.cls) b2 = b1;
                  b1 = node;
                } else if (node.cls !== b1.cls && (!b2 || cmp(node, b2) > 0)) {
                  b2 = node;
                }
              }
              return [b1, b2];
            };
            const [burn1, burn2] = pickTop2((a, b) => compareState(a, b, uCount));
            const [unl1, unl2] = uCount < k ? pickTop2((a, b) => compareCore(a, b) || (examSum(b.skipExams) - examSum(a.skipExams))) : [burn1, burn2];
            const nextLevelMap = layers[l + 1][k];

            const tryFreeClass = ci => {
              const cell = sim[ci][l][k];
              if (!cell) return;
              const preds = [];
              const sameList = byClass.get(ci);
              if (sameList) {
                for (const node of sameList) if (model.comparePriority(node.vec, best.vec) === 0) preds.push([node, 0]);
              }
              for (const [p1, p2] of [[burn1, burn2], [unl1, unl2]]) {
                const diff = p1 && p1.cls === ci ? p2 : p1;
                if (diff) preds.push([diff, 1]);
              }
              for (const [pred, sw] of preds) {
                insertState(nextLevelMap, unlockKey, unlockArr, {
                  vec: addVec(pred.vec, cell.pvec), skips: k, switches: pred.switches + sw, skipExams: pred.skipExams, cls: ci,
                  prev: pred, action: { type: 'level', l, k, cls: ci }
                });
              }
            };

            // Unlocked classes + already-unlocked-in-plan locked classes.
            for (let ci = 0; ci < U; ci++) tryFreeClass(ci);
            for (let i = 0; i < unlockArr.length; i++) tryFreeClass(unlockArr[i]);

            // New locked classes (allowed whenever |S| < k, i.e., an earlier unassigned skip exists).
            if (uCount < k) {
              const unlockPreds = unl1 && unl1 !== burn1 ? [unl1, burn1] : [burn1];
              for (let i = 0; i < activeLockedIndices.length; i++) {
                const ci = activeLockedIndices[i];
                if (unlockArr.includes(ci)) continue;
                const cell = sim[ci][l][k];
                if (!cell) continue;
                const { arr: nextArr, key: nextKey } = keyWith(unlockArr, ci);
                for (const pred of unlockPreds) {
                  if (!pred) continue;
                  insertState(nextLevelMap, nextKey, nextArr, {
                    vec: addVec(pred.vec, cell.pvec), skips: k, switches: pred.switches + 1, skipExams: pred.skipExams, cls: ci,
                    prev: pred, action: { type: 'level', l, k, cls: ci }
                  });
                }
              }
            }
          }
          if (Date.now() - lastYield > 14) {
            onProgress?.({ ratio: 0.4 + 0.6 * ((l * (K + 1) + k + 1) / ((L + 1) * (K + 1))) });
            await new Promise(resolve => setTimeout(resolve));
            lastYield = Date.now();
          }
        }
      }
      for (let k = 0; k <= K; k++) {
        for (const bucket of layers[L][k].values()) {
          const uCount = bucket.unlockArr.length;
          const cmp = bestTerminal ? compareCore(bucket.best, bestTerminal) : 1;
          if (!bestTerminal || cmp > 0 || (cmp === 0 && examQuality(bucket.best.skipExams, uCount) > examQuality(bestTerminal.skipExams, bestTerminalUnlockCount))) {
            bestTerminal = bucket.best;
            bestTerminalUnlockCount = uCount;
          }
        }
      }
    }

    if (!bestTerminal) return null;

    // Reconstruct path from terminal node back to root.
    const rawActions = [];
    for (let node = bestTerminal; node && node.action; node = node.prev) rawActions.push(node.action);
    rawActions.reverse();

    const steps = [];
    const totals = model.stats.map(() => 0);
    let prevProf = startProfession;
    for (let i = 0; i < rawActions.length; i++) {
      const act = rawActions[i];
      const seedIdx = act.l + act.k;
      const queueIndex = startQueueIndex + i;
      const level = baseLevel + act.l;
      const displayLevel = level + 1;
      const part3 = slice[act.l].row.part3 === true;
      if (act.type === 'skip') {
        steps.push({
          type: 'skip',
          queueIndex,
          seedIndex: seedIdx,
          seed: seeds[seedIdx],
          level,
          displayLevel,
          part3,
          examMinimum: examMins[seedIdx],
          unlockProfession: null,
          unlockRide: null,
          examOnly100: false,
        });
      } else {
        const meta = classMeta[act.cls];
        const cell = sim[act.cls][act.l][act.k];
        cell.gains.forEach((v, idx) => { totals[idx] += v; });
        const isSwitch = meta.name !== prevProf;
        steps.push({
          type: 'level',
          queueIndex,
          seedIndex: seedIdx,
          seed: seeds[seedIdx],
          level,
          displayLevel,
          part3,
          profession: meta.name,
          ride: cell.ride,
          gains: cell.gains,
          stats: cell.stats,
          plus2: cell.plus2,
          isSwitch,
          isLocked: meta.isLocked,
        });
        prevProf = meta.name;
      }
    }

    assignUnlockSkips(steps, state, item.id);
    const unlockedInPlan = steps.filter(s => s.type === 'skip' && s.unlockProfession).map(s => s.unlockProfession);
    const diff = totals.map((v, i) => v - baselineTotals[i]);
    return {
      startSeed: startEntry.row.seed,
      startQueueIndex,
      baselineEndQueueIndex: slice.at(-1).queueIndex,
      range: { from: range.from, to: range.to },
      levels: L,
      canSkip,
      availableLockedCount: allLocked.length,
      skipsUsed: bestTerminal.skips,
      switches: bestTerminal.switches,
      unlockedInPlan,
      steps,
      totals,
      totalPoints: totalPoints(totals),
      priorityVec: bestTerminal.vec,
      baselineTotals,
      baselinePoints: totalPoints(baselineTotals),
      baselineVec,
      diff,
      deltaPoints: totalPoints(totals) - totalPoints(baselineTotals),
      improves: model.comparePriority(bestTerminal.vec, baselineVec) > 0,
    };
  }

  /* Convert a computed plan into a compact, validated object suitable for item.growthPlan persistence. */
  function serializePlan(plan, { maxSkips, includeLocked, tierCap, priority } = {}) {
    if (!plan?.steps?.length) return null;
    const out = {
      savedAt: new Date().toISOString(),
      seed: plan.startSeed ?? plan.steps[0].seed,
      range: { from: plan.range.from, to: plan.range.to },
      settings: {
        maxSkips: Number.isInteger(maxSkips) ? maxSkips : plan.skipsUsed,
        includeLocked: Boolean(includeLocked),
        ...(Number.isInteger(tierCap) ? { tierCap } : {}),
      },
      totals: [...plan.totals],
      baselineTotals: [...plan.baselineTotals],
      skipsUsed: plan.skipsUsed,
      switches: plan.switches,
      steps: plan.steps.map(step => step.type === 'skip'
        ? {
            type: 'skip',
            seed: step.seed,
            displayLevel: step.displayLevel,
            examMinimum: step.examMinimum,
            ...(step.unlockProfession ? { unlockProfession: step.unlockProfession } : {}),
            ...(step.examOnly100 ? { examOnly100: true } : {}),
          }
        : {
            type: 'level',
            seed: step.seed,
            displayLevel: step.displayLevel,
            profession: step.profession,
            stats: [...step.stats],
            ...(step.plus2?.length ? { plus2: [...step.plus2] } : {}),
            ...(step.isSwitch ? { isSwitch: true } : {}),
            ...(step.isLocked ? { isLocked: true } : {}),
          }),
    };
    if (Array.isArray(priority) && priority.length) out.priority = priority.map(tier => [...tier]);
    return out;
  }

  /* Rebuild derived display totals for a persisted item.growthPlan so the UI renders it identically to a live plan. */
  function hydrateSavedPlan(savedPlan) {
    if (!savedPlan?.steps?.length) return null;
    const totals = savedPlan.totals ? [...savedPlan.totals] : model.stats.map(() => 0);
    if (!savedPlan.totals) {
      for (const step of savedPlan.steps) {
        if (step.type !== 'level') continue;
        for (const stat of step.stats || []) {
          const i = model.stats.indexOf(stat);
          if (i >= 0) totals[i] += step.plus2?.includes(stat) ? 2 : 1;
        }
      }
    }
    const baselineTotals = savedPlan.baselineTotals ? [...savedPlan.baselineTotals] : [...totals];
    const diff = totals.map((v, i) => v - baselineTotals[i]);
    const priority = savedPlan.priority || null;
    const priorityVec = model.priorityVector(totals, priority);
    const baselineVec = model.priorityVector(baselineTotals, priority);
    const unlockedInPlan = savedPlan.steps.filter(s => s.type === 'skip' && s.unlockProfession).map(s => s.unlockProfession);
    const skipsUsed = savedPlan.skipsUsed ?? savedPlan.steps.filter(s => s.type === 'skip').length;
    const switches = savedPlan.switches ?? savedPlan.steps.filter(s => s.type === 'level' && s.isSwitch).length;
    return {
      savedAt: savedPlan.savedAt || null,
      startSeed: savedPlan.seed,
      range: { from: savedPlan.range.from, to: savedPlan.range.to },
      settings: savedPlan.settings || {},
      priority,
      levels: savedPlan.steps.filter(s => s.type === 'level').length,
      skipsUsed,
      switches,
      unlockedInPlan,
      steps: savedPlan.steps.map(step => ({ ...step, plus2: step.plus2 || [] })),
      totals,
      totalPoints: totalPoints(totals),
      priorityVec,
      baselineTotals,
      baselinePoints: totalPoints(baselineTotals),
      baselineVec,
      diff,
      deltaPoints: totalPoints(totals) - totalPoints(baselineTotals),
      improves: model.comparePriority(priorityVec, baselineVec) > 0,
    };
  }

  /* Match a persisted growthPlan against the character's current live forecast without mutating item.seed.rows.
     Returns per-step status ('done' | 'current' | 'upcoming' | 'diverged') and overall alignment. */
  function matchPlanProgress(state, item, c, savedPlan) {
    if (!savedPlan?.steps?.length) return null;
    const doneSeeds = new Set();
    const upcomingSeeds = new Set();
    let currentSeed = null;
    if (seed.ready() && item?.seed) {
      const all = seed.queueRows(state, item, c, 0, Infinity);
      const afterUpgraded = all.findLastIndex(row => row.status === 'upgraded') + 1;
      const firstNormalIdx = all.findIndex((row, idx) => idx >= afterUpgraded && row.status === 'normal');
      for (let i = 0; i < all.length; i++) {
        const row = all[i];
        if (firstNormalIdx < 0 || i < firstNormalIdx || row.status !== 'normal') {
          doneSeeds.add(row.seed);
        } else {
          if (i === firstNormalIdx) currentSeed = row.seed;
          upcomingSeeds.add(row.seed);
        }
      }
      // Also extend upcomingSeeds along the deterministic RNG chain in case the plan includes skips past all.length.
      if (all.length) {
        let s = all.at(-1).seed;
        const extra = savedPlan.steps.length + 10;
        for (let i = 0; i < extra; i++) {
          s = seed.internals.advance(s);
          upcomingSeeds.add(s);
        }
      }
    }
    let doneCount = 0, upcomingCount = 0, divergedCount = 0, currentIndex = -1;
    const statuses = savedPlan.steps.map((step, index) => {
      if (currentSeed !== null && step.seed === currentSeed) {
        currentIndex = index;
        upcomingCount++;
        return 'current';
      }
      if (doneSeeds.has(step.seed)) { doneCount++; return 'done'; }
      if (upcomingSeeds.has(step.seed)) { upcomingCount++; return 'upcoming'; }
      divergedCount++;
      return 'diverged';
    });
    const total = savedPlan.steps.length;
    const alignment = doneCount === total ? 'completed'
      : divergedCount === total ? 'diverged'
      : divergedCount > 0 ? 'partial'
      : 'aligned';
    return { statuses, doneCount, upcomingCount, divergedCount, currentIndex, alignment };
  }

  return { MAX_SKIPS_LIMIT, candidateClasses, optimize, serializePlan, hydrateSavedPlan, matchPlanProgress };
})();

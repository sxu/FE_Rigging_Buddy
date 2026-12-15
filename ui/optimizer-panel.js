/* 成长规划 (examDialog's third view): per-character stat priority editor, unlocked-class pills,
   optional locked-class shortlist (default all on with 全选/全部取消), skip-budget stepper,
   and multi-step class-switch / exam-skip optimizer preview + apply-to-forecast. */
function createOptimizerPanel({ dialog, col, applyButton, undoButton, item, c, stats, stack, getRange, getCap, level, icon, onPriorityChanged, onUnlocksChanged, onLockedToggle, onPlanApplied }) {
  const model = window.RiggingModel;
  const actions = window.RiggingActions;
  const optimizer = window.RiggingOptimizer;
  const counted = stats.levels.length > 0;

  let active = false;
  let maxSkips = 3;
  let includeLocked = false;
  // Set of locked class names currently enabled in the shortlist; lockedAllMode stays true until user unchecks anything.
  let lockedSelection = null;
  let lockedAllMode = true;
  let lockedExpanded = true;
  let activeTier = 0; // Index of the tier currently targeted when tapping stats in the priority editor.
  let emptyExtraTier = false; // True right after user taps "+ 新梯队" before adding its first stat.
  let currentPlan = null;
  let appliedSnapshot = null;
  let appliedSignature = null;
  let runSeq = 0;
  let computing = false;

  const esc = text => String(text).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const signed = d => d > 0 ? `+${d}` : d < 0 ? `−${-d}` : '±0';
  const planSignature = plan => plan ? JSON.stringify([plan.startQueueIndex, plan.steps.map(s => s.type === 'skip' ? ['s', s.unlockProfession] : ['l', s.profession])]) : '';

  function tiersCopy() {
    return (item.statPriority || []).map(tier => [...tier]);
  }

  function editableTiers() {
    const tiers = tiersCopy();
    if (!tiers.length) return [[]];
    if (emptyExtraTier) tiers.push([]);
    return tiers;
  }

  function syncActiveTier() {
    const tiers = editableTiers();
    if (activeTier >= tiers.length) activeTier = Math.max(0, tiers.length - 1);
    if (activeTier < 0) activeTier = 0;
  }

  function updatePriority(nextTiers) {
    actions.setStatPriority(item, nextTiers);
    emptyExtraTier = false;
    syncActiveTier();
    onPriorityChanged?.();
    renderControls();
    void recompute();
  }

  function handleStatClick(stat) {
    const tiers = editableTiers();
    syncActiveTier();
    const curIdx = tiers.findIndex(t => t.includes(stat));
    if (curIdx === activeTier) {
      // Clicking a stat in the active tier returns it to unranked.
      tiers[curIdx] = tiers[curIdx].filter(s => s !== stat);
    } else {
      if (curIdx >= 0) tiers[curIdx] = tiers[curIdx].filter(s => s !== stat);
      tiers[activeTier].push(stat);
    }
    const hadEmptyTail = emptyExtraTier && tiers.at(-1)?.length > 0;
    const cleaned = tiers.filter(t => t.length > 0);
    if (hadEmptyTail) activeTier = cleaned.length - 1;
    else if (activeTier >= cleaned.length) activeTier = Math.max(0, cleaned.length - 1);
    updatePriority(cleaned);
  }

  function addNewTier() {
    const tiers = tiersCopy();
    if (!tiers.length) {
      activeTier = 0;
      emptyExtraTier = false;
    } else if (!emptyExtraTier) {
      emptyExtraTier = true;
      activeTier = tiers.length;
    } else {
      activeTier = tiers.length;
    }
    renderControls();
  }

  function moveTier(index, delta) {
    const tiers = tiersCopy();
    const target = index + delta;
    if (target < 0 || target >= tiers.length) return;
    [tiers[index], tiers[target]] = [tiers[target], tiers[index]];
    activeTier = target;
    updatePriority(tiers);
  }

  function resetPriority() {
    activeTier = 0;
    emptyExtraTier = false;
    updatePriority([]);
  }

  // Ensure lockedSelection stays synced with the allowed locked classes at current range & tier cap.
  function lockedList() {
    const { unlocked, allLocked } = optimizer.candidateClasses(state, item, c, stats, getRange(), { tierCap: getCap(), includeLocked: true });
    if (lockedSelection === null || lockedAllMode) {
      lockedSelection = new Set(allLocked);
    } else {
      // Drop classes no longer in allLocked (e.g. unlocked by user or above tier cap); keep explicit shortlist.
      const allowed = new Set(allLocked);
      for (const name of [...lockedSelection]) if (!allowed.has(name)) lockedSelection.delete(name);
    }
    return { unlocked, allLocked };
  }

  function priorityEditorMarkup() {
    const tiers = editableTiers();
    syncActiveTier();
    const ranked = new Set(tiers.flat());
    const unranked = model.stats.filter(stat => !ranked.has(stat));
    const hasPriority = Boolean(item.statPriority?.length);
    const canAddTier = hasPriority && !emptyExtraTier && unranked.length > 0;

    const tierRows = tiers.map((tier, idx) => {
      const isSelected = idx === activeTier;
      const canUp = idx > 0 && tier.length > 0;
      const canDown = idx < (item.statPriority?.length || 0) - 1 && tier.length > 0;
      const chips = tier.length
        ? tier.map(stat => `<button type="button" class="plan-stat-chip in-tier" data-plan-stat="${stat}" aria-label="${stat}，第${idx + 1}优先级，点击${isSelected ? '移回未分级' : `移至 T${activeTier + 1}`}">${stat}</button>`).join('')
        : `<span class="plan-tier-empty">点击下方属性加入 T${idx + 1}</span>`;
      const arrows = tier.length && (item.statPriority?.length || 0) > 1
        ? `<span class="plan-tier-order"><button type="button" class="plan-tier-move" data-plan-tier-move="${idx}:-1" ${canUp ? '' : 'disabled'} aria-label="上移 T${idx + 1}">↑</button><button type="button" class="plan-tier-move" data-plan-tier-move="${idx}:1" ${canDown ? '' : 'disabled'} aria-label="下移 T${idx + 1}">↓</button></span>`
        : '';
      return `<div class="plan-tier-row${isSelected ? ' active' : ''}" data-plan-tier="${idx}"><button type="button" class="plan-tier-badge" data-plan-select-tier="${idx}" aria-pressed="${isSelected}" aria-label="选择第${idx + 1}优先级梯队">T${idx + 1}</button><div class="plan-tier-chips">${chips}</div>${arrows}</div>`;
    }).join('');

    const unrankedChips = unranked.length
      ? unranked.map(stat => `<button type="button" class="plan-stat-chip" data-plan-stat="${stat}" aria-label="${stat}，未分级，点击加入 T${activeTier + 1}">${stat}</button>`).join('')
      : '<span class="plan-tier-empty">全部属性已分级</span>';

    return `<section class="plan-card plan-priority-card" aria-label="属性优先级">
      <div class="plan-card-head">
        <div class="plan-card-title-wrap">
          <h3 class="better-caption">属性优先级</h3>
          <span class="plan-hint">同梯队并列，按 T1→T2… 逐级比较，未分级作末位</span>
        </div>
        <div class="plan-head-actions">
          ${canAddTier ? '<button type="button" class="growth-action" data-plan-add-tier>+ 新梯队</button>' : ''}
          <button type="button" class="growth-action" data-plan-reset-priority ${hasPriority ? '' : 'disabled'}>重置</button>
        </div>
      </div>
      <div class="plan-tiers">${tierRows}</div>
      <div class="plan-unranked">
        <span class="plan-unranked-label">未分级</span>
        <div class="plan-tier-chips">${unrankedChips}</div>
      </div>
    </section>`;
  }

  function settingsMarkup() {
    const { unlocked, allLocked } = lockedList();
    const baseSet = new Set(window.PROFESSIONS.base);
    const unlockedChips = unlocked.map(name => {
      const isBase = baseSet.has(name);
      const isMarked = actions.classUnlocked(item, name);
      const removable = !isBase && isMarked;
      return `<span class="plan-class-pill${removable ? ' removable' : ''}">${icon(name)}<span class="game-text">${esc(name)}</span>${removable ? `<button type="button" class="plan-pill-x" data-plan-unlock-remove="${esc(name)}" aria-label="取消已解锁 ${esc(name)}">×</button>` : ''}</span>`;
    }).join('');

    let lockedSection = '';
    if (includeLocked) {
      const selectedCount = allLocked.filter(name => lockedSelection.has(name)).length;
      const anySelected = selectedCount > 0;
      const lockedChips = allLocked.length
        ? allLocked.map(name => {
            const on = lockedSelection.has(name);
            return `<button type="button" class="plan-locked-chip${on ? ' selected' : ''}" data-plan-locked-toggle="${esc(name)}" aria-pressed="${on}">${icon(name)}<span class="game-text">${esc(name)}</span></button>`;
          }).join('')
        : '<span class="plan-tier-empty">当前阶级范围内没有未解锁职业</span>';
      lockedSection = `<div class="plan-locked-box">
        <div class="plan-locked-head">
          <button type="button" class="plan-locked-fold" data-plan-locked-fold aria-expanded="${lockedExpanded}">候选未解锁职业 <span class="plan-count-badge">${selectedCount}/${allLocked.length}</span></button>
          <div class="plan-head-actions">
            <button type="button" class="growth-action" data-plan-locked-all="${anySelected ? 'none' : 'all'}" ${allLocked.length ? '' : 'disabled'}>${anySelected ? '全部取消' : '全选'}</button>
          </div>
        </div>
        <div class="plan-locked-list"${lockedExpanded ? '' : ' hidden'}>${lockedChips}</div>
      </div>`;
    }

    return `<section class="plan-card plan-settings-card" aria-label="规划参数">
      <div class="plan-controls-grid">
        <div class="plan-control-row">
          <span class="plan-control-label">跳过上限<small>每次考试推进 1 步随机数</small></span>
          <div class="plan-stepper" role="group" aria-label="跳过上限">
            <button type="button" class="plan-step-btn" data-plan-skip="-1" ${maxSkips <= 0 ? 'disabled' : ''} aria-label="减少跳过上限">−</button>
            <span class="plan-step-val" aria-live="polite">${maxSkips}</span>
            <button type="button" class="plan-step-btn" data-plan-skip="1" ${maxSkips >= optimizer.MAX_SKIPS_LIMIT ? 'disabled' : ''} aria-label="增加跳过上限">+</button>
          </div>
        </div>
        <div class="plan-control-row">
          <label class="plan-switch-label">
            <input type="checkbox" class="plan-checkbox" data-plan-include-locked ${includeLocked ? 'checked' : ''}>
            <span>允许未解锁职业<small>转入未解锁职业需消耗 1 次考试跳过</small></span>
          </label>
        </div>
      </div>
      <div class="plan-unlocked-box">
        <div class="plan-unlocked-head">
          <span class="plan-sub-label">已解锁职业 <span class="plan-count-badge">${unlocked.length}</span></span>
          <button type="button" class="growth-action" data-plan-unlock-add aria-haspopup="dialog">+ 标记已解锁</button>
        </div>
        <div class="plan-class-pills">${unlockedChips}</div>
      </div>
      ${lockedSection}
    </section>`;
  }

  function priorityTagFor(stat) {
    const tiers = item.statPriority;
    if (!tiers?.length) return '';
    const idx = tiers.findIndex(t => t.includes(stat));
    return idx >= 0 ? `<em class="plan-t-badge">T${idx + 1}</em>` : '';
  }

  function statTierClass(stat) {
    const tiers = item.statPriority;
    if (!tiers?.length) return '';
    const idx = tiers.findIndex(t => t.includes(stat));
    if (idx === 0) return ' is-t1';
    if (idx > 0) return ' is-ranked';
    return '';
  }

  function summaryBoardMarkup(plan) {
    const scale = Math.max(1, ...plan.diff.map(Math.abs));
    return `<span class="mini-stats plan-mini-stats" aria-hidden="true">${model.stats.map((stat, i) => {
      const value = plan.totals[i], d = plan.diff[i];
      const deltaText = d > 0 ? `<i class="exam-up">+${d}</i>` : d < 0 ? `<i class="exam-down">−${-d}</i>` : '';
      const bar = d ? `<i class="growth-bar ${d > 0 ? 'up' : 'down'}" style="--bar:${Math.abs(d) / scale}"></i>` : '';
      return `<span class="mini-stat ${value ? 'active' : ''} ${d > 0 ? 'more' : d < 0 ? 'less' : ''}${statTierClass(stat)}" style="--row:${i < 5 ? i + 1 : i - 3};--col:${i < 5 ? 1 : 2}"><span>${stat}${priorityTagFor(stat)}</span><b>${value || '—'}${deltaText}</b>${bar}</span>`;
    }).join('')}</span>`;
  }

  function timelineMarkup(plan) {
    return `<ol class="plan-timeline">${plan.steps.map(step => {
      if (step.type === 'skip') {
        const isUnlock = Boolean(step.unlockProfession);
        const classInfo = isUnlock
          ? `<span class="plan-step-class">${icon(step.unlockProfession)}<span class="game-text">${esc(step.unlockProfession)}</span>${step.examOnly100 ? '<span class="plan-tag plan-tag-warn">仅100%</span>' : ''}</span>`
          : '<span class="plan-step-muted">任意考试（推进随机数）</span>';
        return `<li class="plan-step plan-step-skip${isUnlock ? ' is-unlock' : ''}">
          <span class="plan-step-lv">LV ${step.displayLevel}<small>前</small></span>
          <span class="plan-step-kind"><span class="plan-tag ${isUnlock ? 'plan-tag-gold' : 'plan-tag-skip'}">${isUnlock ? '考试解锁' : '考试跳过'}</span></span>
          <div class="plan-step-main">${classInfo}</div>
          <span class="plan-exam-rate">及格率 ≥<b>${step.examMinimum}</b>%</span>
        </li>`;
      }
      const statChips = step.stats.length
        ? step.stats.map(stat => {
            const p2 = step.plus2.includes(stat);
            return `<span class="plan-gain-chip${statTierClass(stat)}${p2 ? ' is-plus2' : ''}">${stat}${p2 ? '+2' : ''}</span>`;
          }).join('')
        : '<span class="plan-step-muted">无上涨</span>';
      const points = step.stats.length + step.plus2.length;
      return `<li class="plan-step plan-step-level${step.isSwitch ? ' is-switch' : ''}">
        <span class="plan-step-lv better-level">${esc(level(step.displayLevel))}</span>
        <span class="plan-step-class">${icon(step.profession)}<span class="game-text">${esc(step.profession)}</span>${step.isSwitch ? '<span class="plan-tag plan-tag-switch">转职</span>' : ''}${step.isLocked ? '<span class="plan-tag plan-tag-new">新</span>' : ''}</span>
        <div class="plan-step-gains">${statChips}</div>
        <span class="plan-step-pts">+${points}</span>
      </li>`;
    }).join('')}</ol>`;
  }

  function resultMarkup() {
    if (!counted) return '<p class="better-none">没有可以规划的预测</p>';
    if (computing && !currentPlan) return '<p class="plan-status">正在计算最优成长方案…</p>';
    if (!currentPlan) return '<p class="better-none">当前条件下无法生成方案</p>';

    const plan = currentPlan;
    const unlockLine = plan.unlockedInPlan.length
      ? `<div class="plan-metric"><span>新解锁</span><b>${plan.unlockedInPlan.map(esc).join('、')}</b></div>`
      : '';
    const statusNote = plan.improves
      ? '<span class="plan-tag plan-tag-good">优于当前预测</span>'
      : '<span class="plan-tag plan-tag-skip">当前预测已最优</span>';
    const tierSummary = item.statPriority?.length
      ? `<div class="plan-tier-compare">${item.statPriority.map((tier, idx) => {
          const val = plan.priorityVec[idx] || 0, base = plan.baselineVec[idx] || 0, d = val - base;
          return `<span class="plan-tier-pill"><b>T${idx + 1}</b> ${tier.join('/')} <strong>${val}</strong>${d ? `<i class="${d > 0 ? 'exam-up' : 'exam-down'}">(${signed(d)})</i>` : ''}</span>`;
        }).join('')}</div>`
      : '';

    return `<section class="plan-card plan-result-card${computing ? ' is-loading' : ''}" aria-label="规划结果">
      <div class="plan-card-head">
        <div class="plan-card-title-wrap">
          <h3 class="better-caption">最优方案 · ${esc(level(plan.range.from))}${plan.range.from === plan.range.to ? '' : `–${esc(level(plan.range.to))}`}</h3>
          ${statusNote}
        </div>
        ${computing ? '<span class="plan-hint">更新中…</span>' : ''}
      </div>
      <div class="plan-summary-row">
        <div class="better-node exam-node plan-summary-node">
          <span class="better-card">
            <span class="exam-gain"><b>${plan.totalPoints}</b>${plan.deltaPoints ? `<small class="${plan.deltaPoints > 0 ? 'plan-delta-up' : ''}">${signed(plan.deltaPoints)}</small>` : ''}</span>
            ${summaryBoardMarkup(plan)}
          </span>
        </div>
        <div class="plan-metrics">
          <div class="plan-metric"><span>总点数</span><b>${plan.totalPoints}</b><small>当前预测 ${plan.baselinePoints}（${signed(plan.deltaPoints)}）</small></div>
          <div class="plan-metric"><span>考试跳过</span><b>${plan.skipsUsed} / ${maxSkips}</b><small>次</small></div>
          <div class="plan-metric"><span>转职次数</span><b>${plan.switches}</b><small>次</small></div>
          ${unlockLine}
          ${tierSummary}
        </div>
      </div>
      <h4 class="plan-sub-heading">步骤明细</h4>
      ${timelineMarkup(plan)}
    </section>`;
  }

  function syncFooter() {
    if (!applyButton || !undoButton) return;
    applyButton.hidden = !active || !counted;
    const isApplied = Boolean(appliedSignature && currentPlan && appliedSignature === planSignature(currentPlan));
    applyButton.disabled = !currentPlan || computing || isApplied;
    applyButton.textContent = isApplied ? '已应用到预测' : '应用到预测';
    undoButton.hidden = !active || !appliedSnapshot;
  }

  function renderControls() {
    const controlsHost = col.querySelector('.plan-controls-host');
    if (controlsHost) controlsHost.innerHTML = priorityEditorMarkup() + settingsMarkup();
  }

  function renderResult() {
    const resultHost = col.querySelector('.plan-result-host');
    if (resultHost) resultHost.innerHTML = resultMarkup();
    syncFooter();
  }

  function drawFull() {
    if (!counted) {
      col.innerHTML = '<p class="better-none">没有可以规划的预测</p>';
      syncFooter();
      return;
    }
    col.innerHTML = `<div class="plan-controls-host">${priorityEditorMarkup()}${settingsMarkup()}</div><div class="plan-result-host">${resultMarkup()}</div>`;
    syncFooter();
  }

  async function recompute() {
    if (!active || !counted) return;
    const mySeq = ++runSeq;
    computing = true;
    renderResult();
    const { allLocked } = lockedList();
    const pool = includeLocked ? new Set(allLocked.filter(name => lockedSelection.has(name))) : null;
    try {
      const plan = await optimizer.optimize({
        state,
        item,
        c,
        stats,
        range: getRange(),
        maxSkips,
        includeLocked,
        lockedPool: pool,
        tierCap: getCap(),
      });
      if (mySeq !== runSeq || !active) return;
      currentPlan = plan;
    } finally {
      if (mySeq === runSeq) {
        computing = false;
        renderResult();
      }
    }
  }

  function openUnlockPicker() {
    const opened = [];
    const layers = { opened, add(layer) { stack.add(layer); opened.push(layer); }, get closing() { return stack.closing; } };
    const part3 = stats.part3 === true;
    const markPressed = () => opened[0]?.querySelectorAll('[data-class]').forEach(button => {
      button.setAttribute('aria-pressed', String(actions.classUnlocked(item, button.dataset.class)));
    });
    professionDialog(null, false, false, chosen => {
      if (window.PROFESSIONS.base.includes(chosen)) return;
      actions.setClassUnlocked(item, chosen, !actions.classUnlocked(item, chosen));
      markPressed();
      onUnlocksChanged?.();
      renderControls();
      void recompute();
    }, () => setTimeout(() => { if (dialog.open && !stack.closing) col.querySelector('[data-plan-unlock-add]')?.focus({ preventScroll: true }); }), [item.id], layers, part3);
    if (opened[0]) {
      const title = opened[0].querySelector('#profession-title');
      if (title) title.textContent = '标记已解锁职业';
      markPressed();
    }
  }

  function applyPlan() {
    if (!currentPlan || computing) return;
    const snap = optimizer.applyPlanToForecast(state, item, c, currentPlan);
    if (!snap) return;
    if (!appliedSnapshot) appliedSnapshot = snap;
    appliedSignature = planSignature(currentPlan);
    syncFooter();
    onPlanApplied?.();
    if (typeof notify === 'function') notify('已将最优成长方案应用到预测队列');
  }

  function undoApply() {
    if (!appliedSnapshot) return;
    optimizer.restoreForecastSnapshot(item, appliedSnapshot);
    appliedSnapshot = null;
    appliedSignature = null;
    syncFooter();
    onPlanApplied?.();
    if (typeof notify === 'function') notify('已撤销成长规划应用');
  }

  function onClick(e) {
    if (!active) return false;
    if (e.target.closest('[data-plan-apply]')) { applyPlan(); return true; }
    if (e.target.closest('[data-plan-undo]')) { undoApply(); return true; }
    const statBtn = e.target.closest('[data-plan-stat]');
    if (statBtn) { handleStatClick(statBtn.dataset.planStat); return true; }
    const selectTier = e.target.closest('[data-plan-select-tier]');
    if (selectTier) { activeTier = Number(selectTier.dataset.planSelectTier); renderControls(); return true; }
    const tierRow = e.target.closest('[data-plan-tier]');
    if (tierRow && !e.target.closest('button')) { activeTier = Number(tierRow.dataset.planTier); renderControls(); return true; }
    if (e.target.closest('[data-plan-add-tier]')) { addNewTier(); return true; }
    if (e.target.closest('[data-plan-reset-priority]')) { resetPriority(); return true; }
    const moveBtn = e.target.closest('[data-plan-tier-move]');
    if (moveBtn) {
      const [idx, delta] = moveBtn.dataset.planTierMove.split(':').map(Number);
      moveTier(idx, delta);
      return true;
    }
    const skipBtn = e.target.closest('[data-plan-skip]');
    if (skipBtn) {
      const next = Math.max(0, Math.min(optimizer.MAX_SKIPS_LIMIT, maxSkips + Number(skipBtn.dataset.planSkip)));
      if (next !== maxSkips) { maxSkips = next; renderControls(); void recompute(); }
      return true;
    }
    const unlockRemove = e.target.closest('[data-plan-unlock-remove]');
    if (unlockRemove) {
      actions.setClassUnlocked(item, unlockRemove.dataset.planUnlockRemove, false);
      onUnlocksChanged?.();
      renderControls();
      void recompute();
      return true;
    }
    if (e.target.closest('[data-plan-unlock-add]')) { openUnlockPicker(); return true; }
    if (e.target.closest('[data-plan-locked-fold]')) {
      lockedExpanded = !lockedExpanded;
      renderControls();
      return true;
    }
    const allToggle = e.target.closest('[data-plan-locked-all]');
    if (allToggle) {
      const { allLocked } = lockedList();
      const selectAll = allToggle.dataset.planLockedAll === 'all';
      lockedAllMode = selectAll;
      lockedSelection = selectAll ? new Set(allLocked) : new Set();
      renderControls();
      void recompute();
      return true;
    }
    const lockedChip = e.target.closest('[data-plan-locked-toggle]');
    if (lockedChip) {
      const { allLocked } = lockedList();
      const name = lockedChip.dataset.planLockedToggle;
      if (lockedSelection.has(name)) lockedSelection.delete(name); else lockedSelection.add(name);
      lockedAllMode = allLocked.length > 0 && allLocked.every(n => lockedSelection.has(n));
      renderControls();
      void recompute();
      return true;
    }
    return false;
  }

  function onChange(e) {
    if (!active) return false;
    const box = e.target.closest('[data-plan-include-locked]');
    if (!box) return false;
    includeLocked = box.checked;
    if (includeLocked && lockedSelection === null) lockedList();
    onLockedToggle?.(includeLocked);
    renderControls();
    void recompute();
    return true;
  }

  return {
    col,
    active: () => active,
    includeLocked: () => includeLocked,
    enter() {
      active = true;
      col.hidden = false;
      drawFull();
      void recompute();
    },
    leave() {
      active = false;
      runSeq++;
      computing = false;
      col.hidden = true;
      syncFooter();
    },
    refresh() {
      if (!active) return;
      renderControls();
      void recompute();
    },
    onTierCapChange() {
      if (active && includeLocked) {
        renderControls();
        void recompute();
      }
    },
    onUnlocksChanged() {
      if (!active) return;
      renderControls();
      void recompute();
    },
    click: onClick,
    change: onChange,
  };
}

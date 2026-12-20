/* VocabMatch SRS Main Application */
(function () {
  'use strict';

  const STORAGE_KEY = 'vocab_match_srs_words_v1';
  const EXAMPLES_STORAGE_KEY = 'vocab_match_srs_examples_v1';

  function loadExamplesMap() {
    try {
      const raw = localStorage.getItem(EXAMPLES_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') return parsed;
      }
    } catch (_) {}
    return {};
  }

  function saveExamplesMap(map) {
    localStorage.setItem(EXAMPLES_STORAGE_KEY, JSON.stringify(map));
  }

  const DEFAULT_SAMPLE_WORDS = [
    { word: 'resilient', pos: 'adj.', meaning: '有彈性的、能迅速恢復的' },
    { word: 'allocate', pos: 'v.', meaning: '分配、撥出' },
    { word: 'inevitable', pos: 'adj.', meaning: '不可避免的' },
    { word: 'pragmatic', pos: 'adj.', meaning: '務實的、實事求是的' },
    { word: 'ambiguous', pos: 'adj.', meaning: '模稜兩可的、含糊的' },
    { word: 'implement', pos: 'v.', meaning: '實施、執行' },
    { word: 'consensus', pos: 'n.', meaning: '共識、一致意見' },
    { word: 'mitigate', pos: 'v.', meaning: '減輕、緩和' }
  ];

  const state = {
    words: [],
    activeTab: 'quiz',
    quiz: {
      items: [],          // current round word objects
      enPool: [],         // remaining English item IDs in left pool
      zhPool: [],         // remaining ZH item IDs in right pool
      slots: [],          // [{ enId: string|null, zhId: string|null }]
      selected: null,     // { side: 'en'|'zh', id: string }
      checked: false,
      scheduleInfo: { dueCount: 0, newCount: 0, fillerCount: 0 }
    },
    mcq: {
      items: [],
      index: 0,
      score: 0,
      answered: false,
      wrongWords: [],
      currentDir: 'en-to-zh',
      scheduleInfo: { dueCount: 0, newCount: 0, fillerCount: 0 }
    },
    reviewFilter: 'all',
    reviewSearch: '',
    reviewLimit: 80,
    urgencyLimit: 80
  };

  // ---------- Persistence ----------
  function loadWords() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          state.words = parsed;
          return;
        }
      }
    } catch (_) {}
    // Seed initial demo words for first-time visitors
    const now = Date.now();
    state.words = DEFAULT_SAMPLE_WORDS.map((item, idx) =>
      SRS.createWordRecord(item.word, item.pos, item.meaning, now + idx)
    );
    saveWords(false);
  }

  function saveWords(syncChangedWords = true) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.words));
    updateDueBadge();
    if (syncChangedWords && window.FirebaseSync && window.FirebaseSync.getCurrentUser()) {
      const list = Array.isArray(syncChangedWords) ? syncChangedWords : state.words;
      window.FirebaseSync.syncWordsToCloud(list);
    }
  }

  // ---------- Utilities ----------
  function shuffle(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
  }

  function updateDueBadge() {
    const now = Date.now();
    const dueCount = state.words.filter((w) => SRS.isDue(w, now) || w.isNew).length;
    document.getElementById('nav-due-badge').textContent = dueCount;
  }

  function switchTab(tabName) {
    state.activeTab = tabName;
    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    });
    document.querySelectorAll('.tab-panel').forEach((panel) => {
      panel.classList.toggle('active', panel.id === 'tab-' + tabName);
    });
    if (tabName === 'review') {
      renderReviewTab();
    } else if (tabName === 'urgency') {
      renderUrgencyTab();
    } else if (tabName === 'mcq' && !state.mcq.items.length) {
      startMcqRound();
    }
  }

  // ---------- Quiz Logic ----------
  function startQuizRound(customItems = null) {
    const size = parseInt(document.getElementById('select-quiz-size').value, 10) || 6;
    const mode = document.getElementById('select-quiz-mode').value;

    let selected = [];
    let info = { dueCount: 0, newCount: 0, fillerCount: 0 };

    if (customItems && customItems.length > 0) {
      selected = customItems.slice(0, size);
      info.dueCount = selected.length;
    } else {
      const res = SRS.selectQuizWords(state.words, size, mode);
      selected = res.selected;
      info = { dueCount: res.dueCount, newCount: res.newCount, fillerCount: res.fillerCount };
    }

    state.quiz.items = selected;
    state.quiz.enPool = shuffle(selected.map((w) => w.id));
    state.quiz.zhPool = shuffle(selected.map((w) => w.id));
    state.quiz.slots = selected.map(() => ({
      enId: null,
      zhId: null,
      completedAt: null,
      lastActionDeltaMs: 0,
      editCount: 0,
      eval: null
    }));
    state.quiz.selected = null;
    state.quiz.checked = false;
    state.quiz.firstInteractionAt = null;
    state.quiz.lastActionAt = null;
    state.quiz.scheduleInfo = info;

    renderQuiz();
  }

  function getWordById(id) {
    return state.words.find((w) => w.id === id) || state.quiz.items.find((w) => w.id === id);
  }

  function isPairMatch(enId, zhId) {
    if (!enId || !zhId) return false;
    if (enId === zhId) return true;
    const left = getWordById(enId);
    const right = getWordById(zhId);
    if (!left || !right) return false;
    // Also accept identical word or identical meaning in case of duplicate entries
    return (
      left.word.toLowerCase() === right.word.toLowerCase() &&
      left.meaning === right.meaning
    );
  }

  function placeCardInSlot(side, cardId, slotIndex) {
    if (state.quiz.checked) return;
    const slot = state.quiz.slots[slotIndex];
    if (!slot) return;

    const now = Date.now();
    if (!state.quiz.firstInteractionAt) {
      state.quiz.firstInteractionAt = now;
    }

    const poolKey = side === 'en' ? 'enPool' : 'zhPool';
    const slotKey = side === 'en' ? 'enId' : 'zhId';

    // Remove card from pool or any previous slot
    state.quiz[poolKey] = state.quiz[poolKey].filter((id) => id !== cardId);
    state.quiz.slots.forEach((s) => {
      if (s[slotKey] === cardId) {
        if (s.completedAt) s.editCount = (s.editCount || 0) + 1;
        s[slotKey] = null;
        s.completedAt = null;
      }
    });

    // If target slot already had a card, return it to pool and count as edit
    if (slot[slotKey]) {
      state.quiz[poolKey].push(slot[slotKey]);
      slot.editCount = (slot.editCount || 0) + 1;
    }

    slot[slotKey] = cardId;
    if (slot.enId && slot.zhId) {
      const prevTime = state.quiz.lastActionAt || state.quiz.firstInteractionAt || now;
      slot.lastActionDeltaMs = Math.max(0, now - prevTime);
      slot.completedAt = now;
    } else {
      slot.completedAt = null;
    }

    state.quiz.lastActionAt = now;
    state.quiz.selected = null;
    renderQuiz();
  }

  function returnSlotToPool(side, slotIndex) {
    if (state.quiz.checked) return;
    const slot = state.quiz.slots[slotIndex];
    if (!slot) return;
    const slotKey = side === 'en' ? 'enId' : 'zhId';
    const poolKey = side === 'en' ? 'enPool' : 'zhPool';
    if (slot[slotKey]) {
      if (slot.completedAt) {
        slot.editCount = (slot.editCount || 0) + 1;
      }
      state.quiz[poolKey].push(slot[slotKey]);
      slot[slotKey] = null;
      slot.completedAt = null;
      state.quiz.lastActionAt = Date.now();
      state.quiz.selected = null;
      renderQuiz();
    }
  }

  function handleChipClick(side, cardId) {
    if (state.quiz.checked) return;
    // Toggle selection; if user clicks a chip, they can click any slot, OR auto-place if already selected
    if (state.quiz.selected && state.quiz.selected.side === side && state.quiz.selected.id === cardId) {
      // Second click on same chip: auto-place into first empty slot of that side!
      const slotKey = side === 'en' ? 'enId' : 'zhId';
      const emptyIdx = state.quiz.slots.findIndex((s) => !s[slotKey]);
      if (emptyIdx !== -1) {
        placeCardInSlot(side, cardId, emptyIdx);
        return;
      }
      state.quiz.selected = null;
    } else {
      state.quiz.selected = { side, id: cardId };
    }
    renderQuiz();
  }

  function handleSlotClick(side, slotIndex) {
    if (state.quiz.checked) return;
    const slot = state.quiz.slots[slotIndex];
    const slotKey = side === 'en' ? 'enId' : 'zhId';

    if (state.quiz.selected && state.quiz.selected.side === side) {
      placeCardInSlot(side, state.quiz.selected.id, slotIndex);
      return;
    }

    // If no matching card selected and slot is filled, return card to pool
    if (slot[slotKey]) {
      returnSlotToPool(side, slotIndex);
      return;
    }

    // Convenience: if slot is empty and nothing selected, do nothing or hint
    showToast(side === 'en' ? '請先點選或拖曳一張「英文單字」卡片' : '請先點選或拖曳一張「詞性與中文」卡片');
  }

  function checkQuizAnswers() {
    if (state.quiz.checked) return;
    const incomplete = state.quiz.slots.some((s) => !s.enId || !s.zhId);
    if (incomplete) {
      showToast('請將所有左右空白欄位都配對填滿後再送出！');
      return;
    }

    const now = Date.now();
    const total = state.quiz.slots.length;
    let correctTotal = 0;
    let hesitantTotal = 0;
    const wrongWords = [];
    const changedWords = [];

    // Rank slots by completion timestamp ascending (1..N)
    const ranked = state.quiz.slots
      .map((slot, idx) => ({ idx, completedAt: slot.completedAt || now }))
      .sort((a, b) => a.completedAt - b.completedAt);

    const rankInfoByIdx = new Map();
    ranked.forEach((entry, rankIdx) => {
      const order = rankIdx + 1;
      const slot = state.quiz.slots[entry.idx];
      const deltaMs = rankIdx === 0
        ? (slot.lastActionDeltaMs || 0)
        : Math.max(0, (slot.completedAt || now) - (ranked[rankIdx - 1].completedAt || now));
      rankInfoByIdx.set(entry.idx, { order, deltaMs });
    });

    state.quiz.slots.forEach((slot, slotIdx) => {
      const ok = isPairMatch(slot.enId, slot.zhId);
      const { order, deltaMs } = rankInfoByIdx.get(slotIdx) || { order: slotIdx + 1, deltaMs: 0 };
      const secText = (deltaMs / 1000).toFixed(1) + 's';

      let quality = 'wrong';
      let reason = '';

      if (ok) {
        correctTotal++;
        if (total >= 4 && order === total) {
          quality = 'hesitant';
          reason = `最後第 ${order} 順位（刪去法）`;
        } else if ((slot.editCount || 0) > 0) {
          quality = 'hesitant';
          reason = `曾更換答案（第 ${order} 順位）`;
        } else if (deltaMs > 6500) {
          quality = 'hesitant';
          reason = `思考較久 ${secText}（第 ${order} 順位）`;
        } else if (total >= 5 && order === total - 1 && deltaMs > 4000) {
          quality = 'hesitant';
          reason = `倒數第 2 順位＋思考 ${secText}`;
        } else {
          quality = 'fluent';
          reason = `第 ${order} 順位 · ${secText}`;
        }
        if (quality === 'hesitant') hesitantTotal++;
      }

      slot.eval = { ok, quality, reason, order, deltaMs };

      const idx = state.words.findIndex((w) => w.id === slot.enId);
      if (idx !== -1) {
        state.words[idx] = SRS.recordAnswer(state.words[idx], ok, now, { quality, reason });
        changedWords.push(state.words[idx]);
        if (!ok || quality === 'hesitant') wrongWords.push(state.words[idx]);
      }
    });

    state.quiz.checked = true;
    state.quiz.wrongWords = wrongWords;
    state.quiz.hesitantTotal = hesitantTotal;
    saveWords(changedWords);
    renderQuiz(correctTotal);
  }

  function renderQuiz(checkedCorrectCount = null) {
    const emptyEl = document.getElementById('quiz-empty-state');
    const arenaEl = document.getElementById('quiz-arena');
    const summaryEl = document.getElementById('quiz-schedule-summary');

    const { items, enPool, zhPool, slots, selected, checked, scheduleInfo } = state.quiz;

    if (!items.length) {
      arenaEl.classList.add('hidden');
      emptyEl.classList.remove('hidden');
      summaryEl.textContent = '目前字庫中沒有符合條件的單字';
      return;
    }

    arenaEl.classList.remove('hidden');
    emptyEl.classList.add('hidden');

    const parts = [];
    if (scheduleInfo.dueCount) parts.push(`到期複習 ${scheduleInfo.dueCount} 題`);
    if (scheduleInfo.newCount) parts.push(`新單字 ${scheduleInfo.newCount} 題`);
    if (scheduleInfo.fillerCount) parts.push(`加強練習 ${scheduleInfo.fillerCount} 題`);
    summaryEl.textContent = `本次共 ${items.length} 題（${parts.join(' ＋ ')}）`;

    // Render left English pool
    const enPoolEl = document.getElementById('en-pool');
    enPoolEl.innerHTML = '';
    document.getElementById('en-pool-count').textContent = enPool.length;
    enPool.forEach((id) => {
      const item = getWordById(id);
      if (!item) return;
      const chip = createChipElement('en', item, selected && selected.side === 'en' && selected.id === id);
      enPoolEl.appendChild(chip);
    });

    // Render right ZH pool
    const zhPoolEl = document.getElementById('zh-pool');
    zhPoolEl.innerHTML = '';
    document.getElementById('zh-pool-count').textContent = zhPool.length;
    zhPool.forEach((id) => {
      const item = getWordById(id);
      if (!item) return;
      const chip = createChipElement('zh', item, selected && selected.side === 'zh' && selected.id === id);
      zhPoolEl.appendChild(chip);
    });

    // Render center 2-column blank slots
    const slotsEl = document.getElementById('pair-slots');
    slotsEl.innerHTML = '';
    slots.forEach((slot, idx) => {
      const row = document.createElement('div');
      row.className = 'pair-row';

      const enSlot = createSlotElement('en', slot.enId, idx);
      const zhSlot = createSlotElement('zh', slot.zhId, idx);
      row.appendChild(enSlot);
      row.appendChild(zhSlot);

      if (checked) {
        const ok = isPairMatch(slot.enId, slot.zhId);
        const evalInfo = slot.eval || { ok, quality: ok ? 'fluent' : 'wrong', reason: '' };
        const leftWord = getWordById(slot.enId);
        const fb = document.createElement('div');

        if (!ok) {
          row.classList.add('row-wrong');
          fb.className = 'row-feedback err';
          const posText = leftWord && leftWord.pos ? `${escapeHtml(leftWord.pos)} ` : '';
          const wordText = leftWord ? escapeHtml(leftWord.word) : '';
          const meaningText = leftWord ? escapeHtml(leftWord.meaning) : '';
          fb.innerHTML = `<span>✗ 配對錯誤 — 「${wordText}」正確為：${posText}${meaningText}</span>`;
        } else if (evalInfo.quality === 'hesitant') {
          row.classList.add('row-hesitant');
          fb.className = 'row-feedback hesitant';
          fb.innerHTML = `<span>✓ 配對正確 · 判定不熟（${escapeHtml(evalInfo.reason)}）</span><span>下次複習：${escapeHtml(SRS.formatRelativeDue(leftWord))}</span>`;
        } else {
          row.classList.add('row-correct');
          fb.className = 'row-feedback ok';
          const detail = evalInfo.reason ? `（${escapeHtml(evalInfo.reason)}）` : '';
          fb.innerHTML = `<span>✓ 配對正確${detail}</span><span>下次複習：${escapeHtml(SRS.formatRelativeDue(leftWord))}</span>`;
        }
        row.appendChild(fb);
      }

      slotsEl.appendChild(row);
    });

    // Footer buttons & banner
    const banner = document.getElementById('quiz-result-banner');
    const btnCheck = document.getElementById('btn-check-answers');
    const btnRetryWrong = document.getElementById('btn-retry-wrong');
    const btnNext = document.getElementById('btn-next-round');

    if (checked) {
      const total = slots.length;
      const score = checkedCorrectCount !== null
        ? checkedCorrectCount
        : slots.filter((s) => isPairMatch(s.enId, s.zhId)).length;
      const pct = Math.round((score / total) * 100);
      const hesCount = state.quiz.hesitantTotal || 0;
      const hesNote = hesCount > 0 ? `（含 ${hesCount} 題判定刪去法／耗時較久，已排入加強複習）` : '';
      banner.textContent = `批改完成：答對 ${score} / ${total} 題（正確率 ${pct}%）${hesNote}！`;
      banner.className = 'result-banner ' + (score === total && hesCount === 0 ? 'good' : 'warn');
      banner.classList.remove('hidden');

      btnCheck.classList.add('hidden');
      btnNext.classList.remove('hidden');
      if (state.quiz.wrongWords && state.quiz.wrongWords.length > 0) {
        btnRetryWrong.textContent = '重練錯題與不熟單字';
        btnRetryWrong.classList.remove('hidden');
      } else {
        btnRetryWrong.classList.add('hidden');
      }
    } else {
      banner.classList.add('hidden');
      btnCheck.classList.remove('hidden');
      btnRetryWrong.classList.add('hidden');
      btnNext.classList.add('hidden');
    }
  }

  function createChipElement(side, item, isSelected) {
    const chip = document.createElement('div');
    chip.className = `word-chip ${side === 'en' ? 'en-chip' : 'zh-chip'}${isSelected ? ' selected' : ''}`;
    chip.draggable = !state.quiz.checked;
    chip.dataset.side = side;
    chip.dataset.id = item.id;

    if (side === 'en') {
      chip.textContent = item.word;
    } else {
      if (item.pos) {
        const posSpan = document.createElement('span');
        posSpan.className = 'pos-tag';
        posSpan.textContent = item.pos;
        chip.appendChild(posSpan);
      }
      const meaningSpan = document.createElement('span');
      meaningSpan.textContent = item.meaning;
      chip.appendChild(meaningSpan);
    }

    chip.addEventListener('click', (e) => {
      e.stopPropagation();
      handleChipClick(side, item.id);
    });

    chip.addEventListener('dragstart', (e) => {
      if (state.quiz.checked) return;
      chip.classList.add('dragging');
      e.dataTransfer.setData('application/json', JSON.stringify({ side, id: item.id }));
      e.dataTransfer.effectAllowed = 'move';
    });

    chip.addEventListener('dragend', () => {
      chip.classList.remove('dragging');
    });

    return chip;
  }

  function createSlotElement(side, cardId, slotIndex) {
    const slot = document.createElement('div');
    slot.className = 'slot-box' + (cardId ? ' filled' : '');
    slot.dataset.side = side;
    slot.dataset.index = slotIndex;

    if (cardId) {
      const item = getWordById(cardId);
      if (item) {
        const chip = createChipElement(side, item, false);
        // Clicking a filled slot returns card to pool (unless another chip of same side is selected to swap)
        chip.addEventListener('click', (e) => {
          e.stopPropagation();
          handleSlotClick(side, slotIndex);
        });
        slot.appendChild(chip);
      }
    } else {
      const ph = document.createElement('span');
      ph.className = 'slot-placeholder';
      ph.textContent = side === 'en' ? `英文空位 ${slotIndex + 1}` : `詞性＋中文空位 ${slotIndex + 1}`;
      slot.appendChild(ph);
    }

    slot.addEventListener('click', () => handleSlotClick(side, slotIndex));

    slot.addEventListener('dragover', (e) => {
      if (state.quiz.checked) return;
      e.preventDefault();
      slot.classList.add('drag-over');
    });

    slot.addEventListener('dragleave', () => {
      slot.classList.remove('drag-over');
    });

    slot.addEventListener('drop', (e) => {
      e.preventDefault();
      slot.classList.remove('drag-over');
      if (state.quiz.checked) return;
      try {
        const data = JSON.parse(e.dataTransfer.getData('application/json'));
        if (data && data.side === side && data.id) {
          placeCardInSlot(side, data.id, slotIndex);
        } else {
          showToast(side === 'en' ? '左欄只能放入「英文單字」喔！' : '右欄只能放入「詞性與中文」喔！');
        }
      } catch (_) {}
    });

    return slot;
  }

  // ---------- Import & AI Prompt ----------
  function refreshGeneratedPrompt() {
    const sourceText = document.getElementById('prompt-source-text').value;
    const limit = document.getElementById('prompt-word-limit').value;
    const level = document.getElementById('prompt-level').value;
    document.getElementById('generated-prompt').textContent = VocabParser.generateAIPrompt({
      sourceText,
      limit,
      level
    });
  }

  function previewParsedImport() {
    const raw = document.getElementById('import-raw-text').value;
    const parsed = VocabParser.parseVocabularyInput(raw);
    const previewBox = document.getElementById('import-preview-box');
    const previewList = document.getElementById('import-preview-list');
    const countText = document.getElementById('preview-count-text');
    const dupText = document.getElementById('preview-dup-text');

    previewBox.classList.remove('hidden');
    previewList.innerHTML = '';

    const existingWords = new Set(state.words.map((w) => w.word.toLowerCase()));
    let dupCount = 0;

    parsed.forEach((item) => {
      const isDup = existingWords.has(item.word.toLowerCase());
      if (isDup) dupCount++;
      const row = document.createElement('div');
      row.className = 'preview-item';
      row.innerHTML = `<strong>${escapeHtml(item.word)}</strong> <span class="pos-tag">${escapeHtml(item.pos || '—')}</span> <span>${escapeHtml(item.meaning)}</span>${isDup ? '<span class="muted-text">(已存在)</span>' : ''}`;
      previewList.appendChild(row);
    });

    countText.textContent = `解析成功：${parsed.length} 筆`;
    dupText.textContent = dupCount > 0 ? `其中 ${dupCount} 筆已存在字庫中（將略過重複）` : '';
    return parsed;
  }

  function confirmImport() {
    const parsed = previewParsedImport();
    if (!parsed.length) {
      showToast('沒有解析到有效的單字格式，請檢查輸入內容。');
      return;
    }

    const existingWords = new Set(state.words.map((w) => w.word.toLowerCase()));
    let added = 0;
    const now = Date.now();

    parsed.forEach((item, idx) => {
      if (!existingWords.has(item.word.toLowerCase())) {
        state.words.push(SRS.createWordRecord(item.word, item.pos, item.meaning, now + idx));
        existingWords.add(item.word.toLowerCase());
        added++;
      }
    });

    saveWords();
    showToast(`成功匯入 ${added} 筆新單字！`);
    if (added > 0) {
      document.getElementById('import-raw-text').value = '';
      document.getElementById('import-preview-box').classList.add('hidden');
      startQuizRound();
    }
  }

  function handleUploadedFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (e) => {
      document.getElementById('import-raw-text').value = e.target.result || '';
      previewParsedImport();
      showToast(`已讀取檔案：${file.name}`);
    };
    reader.readAsText(file, 'UTF-8');
  }

  // ---------- Review Tab ----------
  function renderReviewTab(resetLimit = true) {
    if (resetLimit) state.reviewLimit = 80;
    const now = Date.now();
    const total = state.words.length;
    const dueWords = state.words.filter((w) => SRS.isDue(w, now));
    const newWords = state.words.filter((w) => w.isNew);
    const masteredWords = state.words.filter((w) => !w.isNew && w.level >= 4);

    const reviewedWords = state.words.filter((w) => !w.isNew);
    const avgRetention = reviewedWords.length
      ? Math.round(reviewedWords.reduce((sum, w) => sum + SRS.getRetentionPercent(w, now), 0) / reviewedWords.length)
      : 0;

    document.getElementById('stat-due').textContent = dueWords.length;
    document.getElementById('stat-total').textContent = total;
    document.getElementById('stat-new-sub').textContent = `含尚未測驗新單字 ${newWords.length} 筆`;
    document.getElementById('stat-retention').textContent = `${avgRetention}%`;
    document.getElementById('stat-mastered').textContent = masteredWords.length;

    // Stage distribution bars
    const stageBarsEl = document.getElementById('stage-bars');
    stageBarsEl.innerHTML = '';
    SRS.STAGES.forEach((stage) => {
      const count = state.words.filter((w) => !w.isNew && w.level === stage.level).length;
      const col = document.createElement('div');
      col.className = 'stage-col';
      col.innerHTML = `
        <div class="stage-col-count">${count}</div>
        <div class="stage-col-label">${stage.label}</div>
        <div class="stage-col-desc">${stage.desc}</div>
      `;
      stageBarsEl.appendChild(col);
    });

    // Filtered table
    const search = state.reviewSearch.trim().toLowerCase();
    const filtered = state.words.filter((w) => {
      if (state.reviewFilter === 'due' && !SRS.isDue(w, now)) return false;
      if (state.reviewFilter === 'weak' && !SRS.isWeak(w)) return false;
      if (state.reviewFilter === 'new' && !w.isNew) return false;
      if (state.reviewFilter === 'mastered' && (w.isNew || w.level < 4)) return false;
      if (search) {
        const hay = `${w.word} ${w.pos} ${w.meaning}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });

    const tbody = document.getElementById('review-table-body');
    tbody.innerHTML = '';

    const loadMoreWrap = document.getElementById('review-load-more-wrap');
    const loadMoreBtn = document.getElementById('btn-review-load-more');

    if (!filtered.length) {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td colspan="7" style="text-align:center;color:var(--text-muted);padding:24px;">目前篩選條件下沒有單字</td>`;
      tbody.appendChild(tr);
      loadMoreWrap.classList.add('hidden');
      return;
    }

    const visible = filtered.slice(0, state.reviewLimit);
    const frag = document.createDocumentFragment();
    visible.forEach((w) => {
      const ret = SRS.getRetentionPercent(w, now);
      const due = SRS.isDue(w, now);
      const stageLabel = w.isNew ? '新單字' : SRS.STAGES[w.level]?.label || 'Lv.0';
      const fillColor = ret >= 70 ? 'var(--green)' : ret >= 40 ? 'var(--amber)' : 'var(--red)';

      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td><strong>${escapeHtml(w.word)}</strong></td>
        <td>${w.pos ? `<span class="pos-tag">${escapeHtml(w.pos)}</span> ` : ''}${escapeHtml(w.meaning)}</td>
        <td><span class="badge-stage ${due ? 'badge-due' : ''}">${stageLabel}</span></td>
        <td>
          <span class="retention-bar"><span class="retention-fill" style="width:${ret}%;background:${fillColor}"></span></span>
          <span>${w.isNew ? '—' : ret + '%'}</span>
        </td>
        <td>${w.correctCount || 0} / ${w.wrongCount || 0}</td>
        <td>${SRS.formatRelativeDue(w, now)}</td>
        <td>
          <div class="row-actions">
            <button class="btn btn-ghost btn-sm" data-action="reset" data-id="${w.id}" type="button">重設</button>
            <button class="btn btn-ghost btn-sm text-danger" data-action="delete" data-id="${w.id}" type="button">刪除</button>
          </div>
        </td>
      `;
      frag.appendChild(tr);
    });
    tbody.appendChild(frag);

    const remaining = filtered.length - visible.length;
    if (remaining > 0) {
      loadMoreBtn.textContent = `顯示更多（還有 ${remaining} 筆）`;
      loadMoreWrap.classList.remove('hidden');
    } else {
      loadMoreWrap.classList.add('hidden');
    }
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // ---------- MCQ Quiz ----------
  function startMcqRound(customItems = null) {
    const size = parseInt(document.getElementById('select-mcq-size').value, 10) || 10;
    const mode = document.getElementById('select-mcq-mode').value;

    let selected = [];
    let info = { dueCount: 0, newCount: 0, fillerCount: 0 };

    if (customItems && customItems.length > 0) {
      selected = customItems.slice(0, size);
      info.dueCount = selected.length;
    } else {
      const res = SRS.selectQuizWords(state.words, size, mode);
      selected = res.selected;
      info = { dueCount: res.dueCount, newCount: res.newCount, fillerCount: res.fillerCount };
    }

    state.mcq.items = selected;
    state.mcq.index = 0;
    state.mcq.score = 0;
    state.mcq.answered = false;
    state.mcq.wrongWords = [];
    state.mcq.scheduleInfo = info;

    renderMcq();
  }

  function renderMcq() {
    const emptyEl = document.getElementById('mcq-empty-state');
    const stageEl = document.getElementById('mcq-stage');
    const summaryEl = document.getElementById('mcq-summary');
    const summaryText = document.getElementById('mcq-schedule-summary');

    const { items, index, score, scheduleInfo } = state.mcq;

    if (!items.length) {
      emptyEl.classList.remove('hidden');
      stageEl.classList.add('hidden');
      summaryEl.classList.add('hidden');
      summaryText.textContent = '目前字庫中沒有符合條件的單字';
      return;
    }

    emptyEl.classList.add('hidden');

    const parts = [];
    if (scheduleInfo.dueCount) parts.push(`到期複習 ${scheduleInfo.dueCount} 題`);
    if (scheduleInfo.newCount) parts.push(`新單字 ${scheduleInfo.newCount} 題`);
    if (scheduleInfo.fillerCount) parts.push(`加強練習 ${scheduleInfo.fillerCount} 題`);
    summaryText.textContent = `本次共 ${items.length} 題（${parts.join(' ＋ ')}）`;

    if (index >= items.length) {
      stageEl.classList.add('hidden');
      summaryEl.classList.remove('hidden');
      const pct = Math.round((score / items.length) * 100);
      document.getElementById('mcq-summary-title').textContent = `選擇題測驗完成！答對 ${score} / ${items.length} 題（${pct}%）`;
      document.getElementById('mcq-summary-desc').textContent = '本次選擇題練習不影響遺忘曲線紀錄。';
      const retryBtn = document.getElementById('btn-mcq-retry-wrong');
      retryBtn.classList.toggle('hidden', state.mcq.wrongWords.length === 0);
      return;
    }

    summaryEl.classList.add('hidden');
    stageEl.classList.remove('hidden');

    const current = items[index];
    const dirPref = document.getElementById('select-mcq-dir').value;
    const dir = dirPref === 'mixed' ? (Math.random() < 0.5 ? 'en-to-zh' : 'zh-to-en') : dirPref;
    state.mcq.currentDir = dir;
    state.mcq.answered = false;
    state.mcq.correctTapCount = 0;

    document.getElementById('mcq-progress-text').textContent = `第 ${index + 1} / ${items.length} 題`;
    document.getElementById('mcq-score-text').textContent = `答對 ${score} 題`;
    document.getElementById('mcq-progress-bar').style.width = `${Math.round((index / items.length) * 100)}%`;

    const dirEl = document.getElementById('mcq-q-direction');
    const promptEl = document.getElementById('mcq-q-prompt');
    if (dir === 'en-to-zh') {
      dirEl.textContent = '看英文，選出正確的詞性與中文';
      promptEl.textContent = current.word;
    } else {
      dirEl.textContent = '看詞性與中文，選出正確的英文單字';
      promptEl.textContent = `${current.pos ? current.pos + ' ' : ''}${current.meaning}`;
    }

    // Build 4 options (1 correct + up to 3 distractors)
    const distractors = shuffle(state.words.filter((w) => w.id !== current.id)).slice(0, 3);
    const options = shuffle([current, ...distractors]);
    const optionsEl = document.getElementById('mcq-options');
    optionsEl.innerHTML = '';

    const keys = ['A', 'B', 'C', 'D'];
    options.forEach((opt, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mcq-option';
      btn.dataset.id = opt.id;

      const labelText = dir === 'en-to-zh'
        ? `${opt.pos ? opt.pos + ' ' : ''}${opt.meaning}`
        : opt.word;

      btn.innerHTML = `<span class="mcq-option-key">${keys[i]}</span><span>${escapeHtml(labelText)}</span>`;
      btn.addEventListener('click', () => {
        if (!state.mcq.answered) {
          handleMcqAnswer(opt.id, current.id);
        } else if (opt.id === current.id) {
          state.mcq.correctTapCount = (state.mcq.correctTapCount || 0) + 1;
          if (state.mcq.correctTapCount >= 2) {
            state.mcq.index++;
            renderMcq();
          }
        }
      });
      btn.addEventListener('dblclick', () => {
        if (state.mcq.answered && opt.id === current.id) {
          state.mcq.index++;
          renderMcq();
        }
      });
      optionsEl.appendChild(btn);
    });

    document.getElementById('mcq-feedback').classList.add('hidden');
    document.getElementById('btn-mcq-next').classList.add('hidden');
  }

  function handleMcqAnswer(chosenId, correctId) {
    if (state.mcq.answered) return;
    state.mcq.answered = true;
    state.mcq.correctTapCount = 0;

    const isCorrect = chosenId === correctId;
    const currentWord = state.mcq.items[state.mcq.index];

    if (isCorrect) {
      state.mcq.score++;
    } else if (currentWord) {
      state.mcq.wrongWords.push(currentWord);
    }

    document.querySelectorAll('#mcq-options .mcq-option').forEach((btn) => {
      if (btn.dataset.id === correctId) {
        btn.classList.add('correct');
        btn.disabled = false;
        btn.style.cursor = 'pointer';
      } else {
        btn.disabled = true;
        if (btn.dataset.id === chosenId && !isCorrect) {
          btn.classList.add('wrong');
        }
      }
    });

    const fb = document.getElementById('mcq-feedback');
    fb.classList.remove('hidden');
    if (isCorrect) {
      fb.className = 'result-banner good';
      fb.textContent = '✓ 答對了！（點正確選項兩下可下一題）';
    } else {
      fb.className = 'result-banner warn';
      const posTxt = currentWord && currentWord.pos ? `${currentWord.pos} ` : '';
      const wordTxt = currentWord ? currentWord.word : '';
      const meaningTxt = currentWord ? currentWord.meaning : '';
      fb.textContent = `✗ 答錯了 — 正確答案：${wordTxt}（${posTxt}${meaningTxt}）（點正確選項兩下可下一題）`;
    }

    document.getElementById('mcq-score-text').textContent = `答對 ${state.mcq.score} 題`;
    const nextBtn = document.getElementById('btn-mcq-next');
    nextBtn.textContent = state.mcq.index + 1 >= state.mcq.items.length ? '查看結果' : '下一題';
    nextBtn.classList.remove('hidden');
  }

  // ---------- Urgency Minimalist List ----------
  function renderUrgencyTab(resetLimit = true) {
    if (resetLimit) state.urgencyLimit = 80;
    const sorted = SRS.sortByUrgency(state.words, Date.now());
    const examples = loadExamplesMap();
    document.getElementById('urgency-total-count').textContent = `${sorted.length} 筆`;

    const tbody = document.getElementById('urgency-table-body');
    tbody.innerHTML = '';

    const loadMoreWrap = document.getElementById('urgency-load-more-wrap');
    const loadMoreBtn = document.getElementById('btn-urgency-load-more');

    if (!sorted.length) {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td colspan="3" style="text-align:center;color:var(--text-muted);padding:24px;">目前字庫中沒有單字</td>`;
      tbody.appendChild(tr);
      loadMoreWrap.classList.add('hidden');
      return;
    }

    const visible = sorted.slice(0, state.urgencyLimit);
    const frag = document.createDocumentFragment();
    visible.forEach((w) => {
      const ex = examples[String(w.word || '').trim().toLowerCase()];
      const exHtml = ex
        ? `<div class="urgency-example-line"><div>${escapeHtml(ex.en)}</div><div class="urgency-example-zh">${escapeHtml(ex.zh)}</div></div>`
        : '';
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td><strong>${escapeHtml(w.word)}</strong>${exHtml}</td>
        <td>${w.pos ? `<span class="pos-tag">${escapeHtml(w.pos)}</span>` : '—'}</td>
        <td>${escapeHtml(w.meaning)}</td>
      `;
      frag.appendChild(tr);
    });
    tbody.appendChild(frag);

    const remaining = sorted.length - visible.length;
    if (remaining > 0) {
      loadMoreBtn.textContent = `顯示更多（還有 ${remaining} 筆）`;
      loadMoreWrap.classList.remove('hidden');
    } else {
      loadMoreWrap.classList.add('hidden');
    }
  }

  // ---------- Event Bindings ----------
  function bindEvents() {
    // Navigation tabs
    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    // Quiz controls
    document.getElementById('select-quiz-size').addEventListener('change', () => startQuizRound());
    document.getElementById('select-quiz-mode').addEventListener('change', () => startQuizRound());
    document.getElementById('btn-new-round').addEventListener('click', () => startQuizRound());
    document.getElementById('btn-next-round').addEventListener('click', () => startQuizRound());
    document.getElementById('btn-retry-wrong').addEventListener('click', () => {
      if (state.quiz.wrongWords && state.quiz.wrongWords.length) {
        startQuizRound(state.quiz.wrongWords);
      }
    });
    document.getElementById('btn-clear-slots').addEventListener('click', () => {
      if (state.quiz.checked) return;
      state.quiz.enPool = shuffle(state.quiz.items.map((w) => w.id));
      state.quiz.zhPool = shuffle(state.quiz.items.map((w) => w.id));
      state.quiz.slots = state.quiz.items.map(() => ({
        enId: null,
        zhId: null,
        completedAt: null,
        lastActionDeltaMs: 0,
        editCount: 0,
        eval: null
      }));
      state.quiz.selected = null;
      state.quiz.firstInteractionAt = null;
      state.quiz.lastActionAt = null;
      renderQuiz();
    });
    document.getElementById('btn-check-answers').addEventListener('click', checkQuizAnswers);

    document.getElementById('btn-go-import').addEventListener('click', () => switchTab('import'));
    document.getElementById('btn-switch-random').addEventListener('click', () => {
      document.getElementById('select-quiz-mode').value = 'random';
      startQuizRound();
    });

    // Urgency example sentence prompt & import
    document.getElementById('btn-copy-example-prompt').addEventListener('click', async () => {
      const top20 = SRS.sortByUrgency(state.words, Date.now()).slice(0, 20);
      if (!top20.length) {
        showToast('目前字庫中沒有單字');
        return;
      }
      const listText = top20.map((w, i) => `${i + 1}. ${w.word}${w.pos ? ' (' + w.pos + ')' : ''} - ${w.meaning}`).join('\n');
      const promptText = `請為以下 ${top20.length} 個急需複習的英文單字各造 1 個自然實用的英文例句，並附上繁體中文翻譯。\n請嚴格遵守以下輸出格式，不要加入多餘說明、編號或 Markdown 符號，每一行一筆，使用半形直線符號「|」分隔三個欄位：\n\n英文單字 | 英文例句 | 繁體中文翻譯\n\n單字清單：\n${listText}`;
      try {
        await navigator.clipboard.writeText(promptText);
        showToast(`已複製前 ${top20.length} 題 AI 造句提示詞！`);
      } catch (_) {
        showToast('複製失敗，請確認瀏覽器剪貼簿權限');
      }
    });

    document.getElementById('btn-toggle-example-import').addEventListener('click', () => {
      document.getElementById('urgency-example-box').classList.toggle('hidden');
    });

    document.getElementById('btn-apply-examples').addEventListener('click', () => {
      const raw = document.getElementById('urgency-example-input').value.trim();
      if (!raw) {
        showToast('請先貼上 AI 回傳的例句內容');
        return;
      }
      const map = loadExamplesMap();
      let count = 0;
      raw.split(/\r?\n/).forEach((line) => {
        const cleaned = line.trim().replace(/^[\d]+[.)、\s]+/, '').replace(/^[-*•]\s+/, '');
        if (!cleaned || !cleaned.includes('|')) return;
        const parts = cleaned.replace(/^\|+|\|+$/g, '').split('|').map((s) => s.trim());
        if (parts.length >= 3 && parts[0] && parts[1] && parts[2]) {
          map[parts[0].toLowerCase()] = { en: parts[1], zh: parts.slice(2).join(' ') };
          count++;
        }
      });
      if (!count) {
        showToast('未解析到有效例句，請確認格式為：英文 | 英文例句 | 中文翻譯');
        return;
      }
      saveExamplesMap(map);
      document.getElementById('urgency-example-input').value = '';
      document.getElementById('urgency-example-box').classList.add('hidden');
      renderUrgencyTab();
      showToast(`已套用 ${count} 筆例句到急迫度清單！`);
    });

    document.getElementById('btn-clear-examples').addEventListener('click', () => {
      localStorage.removeItem(EXAMPLES_STORAGE_KEY);
      renderUrgencyTab();
      showToast('已清除所有例句');
    });

    // Prompt generator
    ['prompt-source-text', 'prompt-word-limit', 'prompt-level'].forEach((id) => {
      document.getElementById(id).addEventListener('input', refreshGeneratedPrompt);
      document.getElementById(id).addEventListener('change', refreshGeneratedPrompt);
    });

    document.getElementById('btn-copy-prompt').addEventListener('click', async () => {
      const text = document.getElementById('generated-prompt').textContent;
      try {
        await navigator.clipboard.writeText(text);
        showToast('已複製 AI 提示詞到剪貼簿！');
      } catch (_) {
        showToast('複製失敗，請手動選取複製。');
      }
    });

    // Import & File upload
    document.getElementById('btn-fill-sample').addEventListener('click', () => {
      document.getElementById('import-raw-text').value =
        'eloquent | adj. | 雄辯的、有說服力的\nsubsequent | adj. | 隨後的、後來的\ncompromise | n./v. | 妥協、折衷';
      previewParsedImport();
    });
    document.getElementById('btn-preview-import').addEventListener('click', previewParsedImport);
    document.getElementById('btn-confirm-import').addEventListener('click', confirmImport);

    const dropzone = document.getElementById('file-dropzone');
    const fileInput = document.getElementById('input-word-file');
    fileInput.addEventListener('change', (e) => handleUploadedFile(e.target.files[0]));
    dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropzone.classList.add('drag-over');
    });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('drag-over'));
    dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropzone.classList.remove('drag-over');
      if (e.dataTransfer.files[0]) handleUploadedFile(e.dataTransfer.files[0]);
    });

    // Manual add
    document.getElementById('manual-add-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const word = document.getElementById('manual-word').value.trim();
      const pos = document.getElementById('manual-pos').value.trim();
      const meaning = document.getElementById('manual-meaning').value.trim();
      if (!word || !meaning) return;
      state.words.push(SRS.createWordRecord(word, pos, meaning));
      saveWords();
      e.target.reset();
      showToast(`已新增單字：${word}`);
      startQuizRound();
    });

    // Review tab filters & actions
    document.querySelectorAll('.filter-pill').forEach((pill) => {
      pill.addEventListener('click', () => {
        state.reviewFilter = pill.dataset.filter;
        document.querySelectorAll('.filter-pill').forEach((p) => p.classList.remove('active'));
        pill.classList.add('active');
        renderReviewTab();
      });
    });

    let searchTimer = null;
    document.getElementById('review-search').addEventListener('input', (e) => {
      state.reviewSearch = e.target.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => renderReviewTab(), 180);
    });

    document.getElementById('btn-review-load-more').addEventListener('click', () => {
      state.reviewLimit += 80;
      renderReviewTab(false);
    });

    document.getElementById('btn-urgency-load-more').addEventListener('click', () => {
      state.urgencyLimit += 80;
      renderUrgencyTab(false);
    });

    document.getElementById('review-table-body').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-action]');
      if (!btn) return;
      const id = btn.dataset.id;
      const action = btn.dataset.action;
      if (action === 'delete') {
        state.words = state.words.filter((w) => w.id !== id);
        saveWords(false);
        if (window.FirebaseSync && window.FirebaseSync.getCurrentUser()) {
          window.FirebaseSync.deleteWordFromCloud(id);
        }
        renderReviewTab();
        startQuizRound();
        showToast('已刪除該單字');
      } else if (action === 'reset') {
        const idx = state.words.findIndex((w) => w.id === id);
        if (idx !== -1) {
          state.words[idx] = Object.assign({}, state.words[idx], {
            level: 0,
            isNew: true,
            lastReviewedAt: null,
            nextReviewAt: Date.now(),
            updatedAt: Date.now()
          });
          saveWords([state.words[idx]]);
          renderReviewTab();
          showToast('已重設該單字記憶曲線');
        }
      }
    });

    document.getElementById('btn-review-due-now').addEventListener('click', () => {
      document.getElementById('select-quiz-mode').value = 'due_only';
      switchTab('quiz');
      startQuizRound();
    });

    document.getElementById('btn-review-weak-now').addEventListener('click', () => {
      document.getElementById('select-quiz-mode').value = 'weak';
      switchTab('quiz');
      startQuizRound();
    });

    document.getElementById('btn-clear-all-words').addEventListener('click', () => {
      if (!confirm('確定要清空整個單字庫與學習紀錄嗎？建議先匯出備份。')) return;
      state.words = [];
      saveWords(false);
      if (window.FirebaseSync && window.FirebaseSync.getCurrentUser()) {
        window.FirebaseSync.clearAllWordsFromCloud();
      }
      renderReviewTab();
      startQuizRound();
      showToast('已清空單字庫');
    });

    // Google Sign-In / Sign-Out
    document.getElementById('btn-google-signin').addEventListener('click', async () => {
      if (!window.FirebaseSync) return;
      const res = await window.FirebaseSync.signInWithGoogle();
      if (res && !res.ok && !res.redirected) {
        showToast('Google 登入未完成：' + (res.error || '請確認彈出視窗未被封鎖'));
      }
    });

    document.getElementById('btn-google-signout').addEventListener('click', async () => {
      if (!window.FirebaseSync) return;
      await window.FirebaseSync.signOutGoogle();
      showToast('已登出 Google 帳號（目前為本機模式）');
    });

    // MCQ controls
    document.getElementById('select-mcq-dir').addEventListener('change', () => startMcqRound());
    document.getElementById('select-mcq-size').addEventListener('change', () => startMcqRound());
    document.getElementById('select-mcq-mode').addEventListener('change', () => startMcqRound());
    document.getElementById('btn-mcq-restart').addEventListener('click', () => startMcqRound());
    document.getElementById('btn-mcq-next').addEventListener('click', () => {
      state.mcq.index++;
      renderMcq();
    });
    document.getElementById('btn-mcq-next-round').addEventListener('click', () => startMcqRound());
    document.getElementById('btn-mcq-retry-wrong').addEventListener('click', () => {
      if (state.mcq.wrongWords.length) {
        startMcqRound(state.mcq.wrongWords);
      }
    });

    function buildPdfRowsHtml(items) {
      let rowsHtml = '';
      const tdEnStyle = 'border:1px solid #18181b;padding:2px 4px;width:13%;vertical-align:middle;word-break:break-word;color:#000;';
      const tdZhStyle = 'border:1px solid #18181b;padding:2px 4px;width:20.33%;vertical-align:middle;word-break:break-word;color:#000;';
      for (let i = 0; i < items.length; i += 3) {
        rowsHtml += '<tr style="break-inside:avoid;page-break-inside:avoid;">';
        for (let j = 0; j < 3; j++) {
          const item = items[i + j];
          if (item) {
            const zhText = item.pos ? `${item.pos} ${item.meaning}` : item.meaning;
            rowsHtml += `<td class="col-en" style="${tdEnStyle}">${escapeHtml(item.word)}</td><td class="col-zh" style="${tdZhStyle}">${escapeHtml(zhText)}</td>`;
          } else {
            rowsHtml += `<td class="col-en" style="${tdEnStyle}"></td><td class="col-zh" style="${tdZhStyle}"></td>`;
          }
        }
        rowsHtml += '</tr>';
      }
      return rowsHtml;
    }

    function buildPdfTableHtml(items) {
      return `
        <div class="pdf-grid-wrap" style="width:100%;background:#fff;color:#000;">
          <table class="pdf-grid-table" style="width:100%;border-collapse:collapse;table-layout:fixed;font-size:8pt;line-height:1.3;color:#000;">
            <tbody>${buildPdfRowsHtml(items)}</tbody>
          </table>
        </div>
      `;
    }

    // Native vector print / Save as Vector PDF
    document.getElementById('btn-print-pdf').addEventListener('click', () => {
      if (!state.words.length) {
        showToast('目前字庫中沒有單字可以列印');
        return;
      }
      const now = Date.now();
      const sorted = SRS.sortByUrgency(state.words, now);
      const today = new Date(now).toISOString().slice(0, 10);
      document.getElementById('print-sheet').innerHTML = buildPdfTableHtml(sorted);
      const prevTitle = document.title;
      document.title = `最需要複習單字表-${today}`;
      window.print();
      setTimeout(() => {
        document.title = prevTitle;
      }, 300);
    });

    let cachedCjkFontBytes = null;

    async function loadCjkFontBytes() {
      if (cachedCjkFontBytes) return cachedCjkFontBytes;
      const fontUrl = 'https://cdn.jsdelivr.net/npm/@fontsource/noto-sans-tc@5.0.0/files/noto-sans-tc-chinese-traditional-400-normal.woff';
      const res = await fetch(fontUrl);
      if (!res.ok) throw new Error('Font fetch failed: ' + res.status);
      cachedCjkFontBytes = await res.arrayBuffer();
      return cachedCjkFontBytes;
    }

    function splitTextRuns(text) {
      const runs = [];
      const re = /([\u2E80-\u9FFF\uF900-\uFAFF\u3000-\u303F\uFF00-\uFFEF]+)/g;
      let lastIndex = 0;
      let match;
      while ((match = re.exec(text)) !== null) {
        if (match.index > lastIndex) {
          runs.push({ text: text.slice(lastIndex, match.index), isCjk: false });
        }
        runs.push({ text: match[0], isCjk: true });
        lastIndex = re.lastIndex;
      }
      if (lastIndex < text.length) {
        runs.push({ text: text.slice(lastIndex), isCjk: false });
      }
      return runs;
    }

    function wrapTextLines(text, maxWidth, fontSize, cjkFont, latinFont) {
      const lines = [];
      let currentLine = [];
      let currentWidth = 0;

      for (const ch of String(text || '')) {
        const isCjk = /[\u2E80-\u9FFF\uF900-\uFAFF\u3000-\u303F\uFF00-\uFFEF]/.test(ch);
        const font = isCjk ? cjkFont : latinFont;
        let chWidth = 0;
        try {
          chWidth = font.widthOfTextAtSize(ch, fontSize);
        } catch (_) {
          chWidth = fontSize * 0.6;
        }
        if (currentWidth + chWidth > maxWidth && currentLine.length > 0) {
          lines.push(currentLine.join(''));
          currentLine = [ch];
          currentWidth = chWidth;
        } else {
          currentLine.push(ch);
          currentWidth += chWidth;
        }
      }
      if (currentLine.length > 0) {
        lines.push(currentLine.join(''));
      }
      return lines.length ? lines : [''];
    }

    function drawMixedLine(page, lineText, x, y, fontSize, cjkFont, latinFont, color) {
      let cursorX = x;
      const runs = splitTextRuns(lineText);
      for (const run of runs) {
        const font = run.isCjk ? cjkFont : latinFont;
        try {
          page.drawText(run.text, { x: cursorX, y, size: fontSize, font, color });
          cursorX += font.widthOfTextAtSize(run.text, fontSize);
        } catch (_) {
          // Skip any unsupported glyph gracefully
        }
      }
    }

    async function generateVectorPdfBytes(sorted) {
      const { PDFDocument, StandardFonts, rgb } = window.PDFLib;
      const pdfDoc = await PDFDocument.create();
      pdfDoc.registerFontkit(window.fontkit);

      const fontBytes = await loadCjkFontBytes();
      const cjkFont = await pdfDoc.embedFont(fontBytes, { subset: true });
      const latinFont = await pdfDoc.embedFont(StandardFonts.Helvetica);

      // A4 Portrait in points (595.28 x 841.89)
      const pageW = 595.28;
      const pageH = 841.89;
      const marginX = 20;
      const marginY = 22;
      const usableW = pageW - marginX * 2;
      const groupW = usableW / 3;
      const enW = groupW * 0.39;
      const zhW = groupW * 0.61;
      const fontSize = 7.5;
      const lineHeight = 9.8;
      const cellPadX = 3;
      const cellPadY = 2.5;
      const black = rgb(0, 0, 0);
      const borderCol = rgb(0.15, 0.15, 0.15);

      let page = pdfDoc.addPage([pageW, pageH]);
      let cursorY = pageH - marginY;

      for (let i = 0; i < sorted.length; i += 3) {
        const rowItems = [sorted[i], sorted[i + 1], sorted[i + 2]];
        const rowCells = rowItems.map((item) => {
          if (!item) return { enLines: [''], zhLines: [''] };
          const zhText = item.pos ? `${item.pos} ${item.meaning}` : item.meaning;
          return {
            enLines: wrapTextLines(item.word, enW - cellPadX * 2, fontSize, cjkFont, latinFont),
            zhLines: wrapTextLines(zhText, zhW - cellPadX * 2, fontSize, cjkFont, latinFont)
          };
        });

        const maxLines = Math.max(
          ...rowCells.map((c) => Math.max(c.enLines.length, c.zhLines.length))
        );
        const rowH = maxLines * lineHeight + cellPadY * 2;

        if (cursorY - rowH < marginY) {
          page = pdfDoc.addPage([pageW, pageH]);
          cursorY = pageH - marginY;
        }

        const rowBottomY = cursorY - rowH;

        for (let g = 0; g < 3; g++) {
          const groupX = marginX + g * groupW;
          const cell = rowCells[g];

          // Draw EN cell box + text
          page.drawRectangle({
            x: groupX,
            y: rowBottomY,
            width: enW,
            height: rowH,
            borderColor: borderCol,
            borderWidth: 0.6
          });
          cell.enLines.forEach((line, idx) => {
            const textY = cursorY - cellPadY - (idx + 0.82) * lineHeight;
            drawMixedLine(page, line, groupX + cellPadX, textY, fontSize, cjkFont, latinFont, black);
          });

          // Draw ZH cell box + text
          page.drawRectangle({
            x: groupX + enW,
            y: rowBottomY,
            width: zhW,
            height: rowH,
            borderColor: borderCol,
            borderWidth: 0.6
          });
          cell.zhLines.forEach((line, idx) => {
            const textY = cursorY - cellPadY - (idx + 0.82) * lineHeight;
            drawMixedLine(page, line, groupX + enW + cellPadX, textY, fontSize, cjkFont, latinFont, black);
          });
        }

        cursorY -= rowH;
      }

      return await pdfDoc.save();
    }

    // Export 100% Vector PDF (zero blur at any zoom, works on mobile & desktop)
    document.getElementById('btn-export-backup').addEventListener('click', async () => {
      if (!state.words.length) {
        showToast('目前字庫中沒有單字可以匯出');
        return;
      }

      const now = Date.now();
      const sorted = SRS.sortByUrgency(state.words, now);
      const today = new Date(now).toISOString().slice(0, 10);
      document.getElementById('print-sheet').innerHTML = buildPdfTableHtml(sorted);

      if (window.PDFLib && window.fontkit) {
        showToast('正在產生向量 PDF（放大不失真）...');
        try {
          const pdfBytes = await generateVectorPdfBytes(sorted);
          const filename = `最需要複習單字表-${today}.pdf`;
          const blob = new Blob([pdfBytes], { type: 'application/pdf' });
          const url = URL.createObjectURL(blob);

          // Trigger automatic download
          const a = document.createElement('a');
          a.href = url;
          a.download = filename;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);

          // Also show modal with direct links for mobile browsers / PWAs
          const modal = document.getElementById('pdf-modal');
          const dlLink = document.getElementById('btn-pdf-direct-download');
          const openLink = document.getElementById('btn-pdf-open-tab');
          const desc = document.getElementById('pdf-modal-desc');

          dlLink.href = url;
          dlLink.download = filename;
          openLink.href = url;
          desc.textContent = `檔名：${filename}。若未自動下載，請點選下方「下載 PDF 檔案」或「開啟 / 分享 PDF」（下載後可在手機「檔案／下載項目」找到）。`;
          modal.classList.remove('hidden');

          showToast('純向量 PDF 已準備完成！');
          return;
        } catch (err) {
          console.warn('Vector PDF generation failed, falling back to print:', err);
        }
      }

      const prevTitle = document.title;
      document.title = `最需要複習單字表-${today}`;
      window.print();
      setTimeout(() => {
        document.title = prevTitle;
      }, 300);
    });

    document.getElementById('btn-pdf-modal-close').addEventListener('click', () => {
      document.getElementById('pdf-modal').classList.add('hidden');
    });

    document.getElementById('input-import-backup').addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = (ev) => {
        try {
          const data = JSON.parse(ev.target.result);
          if (Array.isArray(data)) {
            state.words = data;
            saveWords();
            startQuizRound();
            renderReviewTab();
            showToast(`已還原 ${data.length} 筆單字紀錄！`);
          }
        } catch (_) {
          showToast('備份檔格式無效');
        }
      };
      reader.readAsText(file, 'UTF-8');
    });
  }

  // ---------- Firebase Bridge ----------
  window.VocabApp = {
    getWords: () => state.words,
    applyCloudWords: (cloudWords) => {
      if (!Array.isArray(cloudWords)) return;
      state.words = cloudWords;
      saveWords(false);
      // Do not wipe an in-progress or already-checked quiz round
      const quizUntouched = !state.quiz.checked && state.quiz.slots.every((s) => !s.enId && !s.zhId);
      if (!state.quiz.items.length || quizUntouched) {
        startQuizRound();
      }
      if (state.activeTab === 'review') renderReviewTab();
      if (state.activeTab === 'urgency') renderUrgencyTab();
      if (state.activeTab === 'mcq' && !state.mcq.items.length) startMcqRound();
    },
    onAuthChanged: (user) => {
      const guestBox = document.getElementById('auth-guest-box');
      const userBox = document.getElementById('auth-user-box');
      const avatarEl = document.getElementById('auth-avatar');
      const nameEl = document.getElementById('auth-name');

      if (user) {
        guestBox.classList.add('hidden');
        userBox.classList.remove('hidden');
        nameEl.textContent = user.displayName || user.email || '已登入';
        if (user.photoURL) {
          avatarEl.src = user.photoURL;
          avatarEl.classList.remove('hidden');
        } else {
          avatarEl.classList.add('hidden');
        }
        showToast(`已登入 Google：${user.displayName || user.email}`);
      } else {
        guestBox.classList.remove('hidden');
        userBox.classList.add('hidden');
      }
    }
  };

  // ---------- Init ----------
  loadWords();
  bindEvents();
  refreshGeneratedPrompt();
  updateDueBadge();
  startQuizRound();
})();

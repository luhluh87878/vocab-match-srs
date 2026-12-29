/* VocabMatch SRS Main Application */
(function () {
  'use strict';

  const STORAGE_KEY = 'vocab_match_srs_words_v1';
  const EXAMPLES_STORAGE_KEY = 'vocab_match_srs_examples_v1';
  const AUTO_DELETE_LEVEL_KEY = 'vocab_match_srs_auto_delete_level_v1';

  function getAutoDeleteLevel() {
    try {
      const raw = localStorage.getItem(AUTO_DELETE_LEVEL_KEY);
      if (raw === null || raw === '') return null;
      const n = parseInt(raw, 10);
      return Number.isInteger(n) && n >= 0 && n <= 6 ? n : null;
    } catch (_) {
      return null;
    }
  }

  function setAutoDeleteLevel(val) {
    try {
      if (val === null || val === '') {
        localStorage.removeItem(AUTO_DELETE_LEVEL_KEY);
      } else {
        localStorage.setItem(AUTO_DELETE_LEVEL_KEY, String(val));
      }
    } catch (_) {}
  }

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

  function saveExamplesMap(map, syncSubset = null) {
    localStorage.setItem(EXAMPLES_STORAGE_KEY, JSON.stringify(map));
    if (syncSubset !== false && window.FirebaseSync && window.FirebaseSync.getCurrentUser()) {
      const toSync = syncSubset && typeof syncSubset === 'object' ? syncSubset : map;
      window.FirebaseSync.syncExamplesToCloud(toSync);
    }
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
      items: [],          // currently visible word objects
      boardEn: [],        // [{ id, matched }]
      boardZh: [],        // [{ id, matched }]
      selected: null,     // { side: 'en'|'zh', id: string }
      matchedBatchIds: [],
      sessionWrongMap: {},
      sessionMatchedCount: 0,
      sessionWrongCount: 0,
      lastActionAt: null,
      isReplacing: false,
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
    urgencySearch: '',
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
    const autoLevel = getAutoDeleteLevel();
    if (autoLevel !== null && syncChangedWords !== false) {
      const toRemove = state.words.filter((w) => !w.isNew && (w.level || 0) >= autoLevel);
      if (toRemove.length > 0) {
        const removeIds = new Set(toRemove.map((w) => w.id));
        state.words = state.words.filter((w) => !removeIds.has(w.id));
        if (Array.isArray(syncChangedWords)) {
          syncChangedWords = syncChangedWords.filter((w) => !removeIds.has(w.id));
        }
        if (window.FirebaseSync && window.FirebaseSync.getCurrentUser()) {
          toRemove.forEach((w) => window.FirebaseSync.deleteWordFromCloud(w.id));
        }
        showToast(
          toRemove.length === 1
            ? `「${toRemove[0].word}」已達 Lv.${autoLevel}，已自動從字庫刪除`
            : `已自動從字庫刪除 ${toRemove.length} 個達 Lv.${autoLevel} 的單字`
        );
      }
    }

    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.words));
    updateDueBadge();
    if (syncChangedWords && window.FirebaseSync && window.FirebaseSync.getCurrentUser()) {
      const list = Array.isArray(syncChangedWords) ? syncChangedWords : state.words;
      if (list.length > 0) {
        window.FirebaseSync.syncWordsToCloud(list);
      }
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

  // ---------- Quiz Logic (2-Column Instant Matching) ----------
  function startQuizRound() {
    const size = parseInt(document.getElementById('select-quiz-size').value, 10) || 6;
    const mode = document.getElementById('select-quiz-mode').value;

    const res = SRS.selectQuizWords(state.words, size, mode);
    const selected = res.selected;
    const info = { dueCount: res.dueCount, newCount: res.newCount, fillerCount: res.fillerCount };

    state.quiz.items = selected;
    state.quiz.boardEn = shuffle(selected).map((w) => ({ id: w.id, matched: false, unselectedRounds: 0 }));
    state.quiz.boardZh = shuffle(selected).map((w) => ({ id: w.id, matched: false }));
    state.quiz.selected = null;
    state.quiz.matchedBatchIds = [];
    state.quiz.sessionWrongMap = {};
    state.quiz.sessionMatchedCount = 0;
    state.quiz.sessionWrongCount = 0;
    state.quiz.lastActionAt = Date.now();
    state.quiz.isReplacing = false;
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
    return (
      left.word.toLowerCase() === right.word.toLowerCase() &&
      left.meaning === right.meaning
    );
  }

  function flashWrongChips(enId, zhId) {
    const enEl = document.querySelector(`#en-pool .word-chip[data-id="${CSS.escape(enId)}"]`);
    const zhEl = document.querySelector(`#zh-pool .word-chip[data-id="${CSS.escape(zhId)}"]`);
    [enEl, zhEl].forEach((el) => {
      if (!el) return;
      el.classList.remove('flash-wrong');
      void el.offsetWidth; // trigger reflow for animation replay
      el.classList.add('flash-wrong');
      setTimeout(() => {
        el.classList.remove('flash-wrong');
      }, 450);
    });
  }

  function replenishMatchedPairs() {
    const mode = document.getElementById('select-quiz-mode').value;
    const size = parseInt(document.getElementById('select-quiz-size').value, 10) || 6;
    const now = Date.now();

    // Increment unselectedRounds for remaining unmatched cards:
    // - 2 rounds unselected: record miss in SRS (keep on board)
    // - 3 rounds unselected: record miss in SRS and replace on board
    const expiredIds = new Set();
    const recordedWords = [];
    let recordedOnlyCount = 0;
    let replacedCount = 0;

    state.quiz.boardEn.forEach((entry) => {
      if (!entry.matched) {
        entry.unselectedRounds = (entry.unselectedRounds || 0) + 1;
        if (entry.unselectedRounds === 2) {
          const wordIdx = state.words.findIndex((w) => w.id === entry.id);
          if (wordIdx !== -1) {
            state.words[wordIdx] = SRS.recordAnswer(state.words[wordIdx], false, now);
            recordedWords.push(state.words[wordIdx]);
            recordedOnlyCount++;
          }
        } else if (entry.unselectedRounds >= 3) {
          expiredIds.add(entry.id);
          const wordIdx = state.words.findIndex((w) => w.id === entry.id);
          if (wordIdx !== -1) {
            state.words[wordIdx] = SRS.recordAnswer(state.words[wordIdx], false, now);
            recordedWords.push(state.words[wordIdx]);
            replacedCount++;
          }
        }
      }
    });

    if (recordedWords.length > 0) {
      saveWords(recordedWords);
      if (replacedCount > 0) {
        showToast(`有 ${replacedCount} 個單字連三輪未選到，已自動換題並記入遺忘曲線！`);
      } else if (recordedOnlyCount > 0) {
        showToast(`有 ${recordedOnlyCount} 個單字連兩輪未選到，已記入遺忘曲線！`);
      }
    }

    const keepIds = new Set(
      state.quiz.boardEn
        .filter((c) => !c.matched && !expiredIds.has(c.id))
        .map((c) => c.id)
    );
    const availableWords = state.words.filter((w) => !keepIds.has(w.id));
    const needCount = state.quiz.matchedBatchIds.length + expiredIds.size;
    const res = SRS.selectQuizWords(availableWords, needCount, mode);
    const nextWords = res.selected;

    // Shuffle new words independently for left and right vacated positions
    const newEnIds = shuffle(nextWords.map((w) => w.id));
    const newZhIds = shuffle(nextWords.map((w) => w.id));

    let enIdx = 0;
    const nextBoardEn = [];
    state.quiz.boardEn.forEach((entry) => {
      if (!entry.matched && !expiredIds.has(entry.id)) {
        nextBoardEn.push(entry);
      } else if (enIdx < newEnIds.length) {
        nextBoardEn.push({ id: newEnIds[enIdx++], matched: false, unselectedRounds: 0 });
      }
    });

    let zhIdx = 0;
    const nextBoardZh = [];
    state.quiz.boardZh.forEach((entry) => {
      if (!entry.matched && !expiredIds.has(entry.id)) {
        nextBoardZh.push(entry);
      } else if (zhIdx < newZhIds.length) {
        nextBoardZh.push({ id: newZhIds[zhIdx++], matched: false });
      }
    });

    // If board became completely empty in due_only/weak mode, try refilling from scratch
    if (nextBoardEn.length === 0) {
      const fresh = SRS.selectQuizWords(state.words, size, mode);
      if (fresh.selected.length > 0) {
        state.quiz.items = fresh.selected;
        state.quiz.boardEn = shuffle(fresh.selected).map((w) => ({ id: w.id, matched: false, unselectedRounds: 0 }));
        state.quiz.boardZh = shuffle(fresh.selected).map((w) => ({ id: w.id, matched: false }));
      } else {
        state.quiz.items = [];
        state.quiz.boardEn = [];
        state.quiz.boardZh = [];
      }
    } else {
      state.quiz.boardEn = nextBoardEn;
      state.quiz.boardZh = nextBoardZh;
      state.quiz.items = nextBoardEn.map((e) => getWordById(e.id)).filter(Boolean);
    }

    state.quiz.matchedBatchIds = [];
    state.quiz.selected = null;
    state.quiz.isReplacing = false;
    state.quiz.lastActionAt = Date.now();
    renderQuiz();
  }

  function handleBoardChipClick(side, cardId) {
    if (state.quiz.isReplacing) return;
    const board = side === 'en' ? state.quiz.boardEn : state.quiz.boardZh;
    const targetEntry = board.find((c) => c.id === cardId);
    if (!targetEntry || targetEntry.matched) return;

    const sel = state.quiz.selected;
    if (!sel) {
      state.quiz.selected = { side, id: cardId };
      renderQuiz();
      return;
    }

    if (sel.side === side) {
      state.quiz.selected = sel.id === cardId ? null : { side, id: cardId };
      renderQuiz();
      return;
    }

    // Opposite sides selected -> grade immediately!
    const enId = side === 'en' ? cardId : sel.id;
    const zhId = side === 'zh' ? cardId : sel.id;
    state.quiz.selected = null;

    const now = Date.now();
    const ok = isPairMatch(enId, zhId);
    const wordIdx = state.words.findIndex((w) => w.id === enId);

    if (!ok) {
      // Wrong: brief red border flash, keep both words on board, record error in SRS immediately
      if (wordIdx !== -1) {
        state.words[wordIdx] = SRS.recordAnswer(state.words[wordIdx], false, now);
        saveWords([state.words[wordIdx]]);
      }
      state.quiz.sessionWrongMap[enId] = (state.quiz.sessionWrongMap[enId] || 0) + 1;
      state.quiz.sessionWrongCount++;
      state.quiz.lastActionAt = now;
      renderQuiz();
      flashWrongChips(enId, zhId);
      return;
    }

    // Correct: mark both cards matched (dimmed + green border + unclickable)
    const enEntry = state.quiz.boardEn.find((c) => c.id === enId);
    const zhEntry = state.quiz.boardZh.find((c) => c.id === zhId);
    if (enEntry) enEntry.matched = true;
    if (zhEntry) zhEntry.matched = true;
    state.quiz.matchedBatchIds.push(enId);
    state.quiz.sessionMatchedCount++;

    const deltaMs = state.quiz.lastActionAt ? Math.max(0, now - state.quiz.lastActionAt) : 0;
    const hadMistake = (state.quiz.sessionWrongMap[enId] || 0) > 0;
    const quality = (hadMistake || deltaMs > 6500) ? 'hesitant' : 'fluent';

    if (wordIdx !== -1) {
      state.words[wordIdx] = SRS.recordAnswer(state.words[wordIdx], true, now, { quality });
      saveWords([state.words[wordIdx]]);
    }
    state.quiz.lastActionAt = now;
    renderQuiz();

    // When 3 pairs (6 cards total) are matched on screen, replace them with 3 new pairs!
    if (state.quiz.matchedBatchIds.length >= 3) {
      state.quiz.isReplacing = true;
      setTimeout(() => {
        replenishMatchedPairs();
      }, 280);
    }
  }

  function renderQuiz() {
    const emptyEl = document.getElementById('quiz-empty-state');
    const arenaEl = document.getElementById('quiz-arena');
    const summaryEl = document.getElementById('quiz-schedule-summary');
    const statsEl = document.getElementById('quiz-session-stats');

    const { boardEn, boardZh, selected, scheduleInfo, sessionMatchedCount, sessionWrongCount } = state.quiz;

    if (statsEl) {
      statsEl.textContent = `已配對 ${sessionMatchedCount} 組 · 答錯 ${sessionWrongCount} 次`;
    }

    if (!boardEn.length) {
      arenaEl.classList.add('hidden');
      emptyEl.classList.remove('hidden');
      summaryEl.textContent = '目前沒有符合條件的待複習單字';
      return;
    }

    arenaEl.classList.remove('hidden');
    emptyEl.classList.add('hidden');

    const parts = [];
    if (scheduleInfo.dueCount) parts.push(`到期複習 ${scheduleInfo.dueCount} 題`);
    if (scheduleInfo.newCount) parts.push(`新單字 ${scheduleInfo.newCount} 題`);
    if (scheduleInfo.fillerCount) parts.push(`加強練習 ${scheduleInfo.fillerCount} 題`);
    summaryEl.textContent = parts.length ? `遺忘曲線優先排程（${parts.join(' ＋ ')}）` : '遺忘曲線連續複習中';

    // Render left English column
    const enPoolEl = document.getElementById('en-pool');
    enPoolEl.innerHTML = '';
    const enRemaining = boardEn.filter((c) => !c.matched).length;
    document.getElementById('en-pool-count').textContent = enRemaining;
    boardEn.forEach((entry) => {
      const item = getWordById(entry.id);
      if (!item) return;
      const isSelected = Boolean(selected && selected.side === 'en' && selected.id === entry.id);
      enPoolEl.appendChild(createChipElement('en', item, isSelected, entry.matched));
    });

    // Render right ZH column
    const zhPoolEl = document.getElementById('zh-pool');
    zhPoolEl.innerHTML = '';
    const zhRemaining = boardZh.filter((c) => !c.matched).length;
    document.getElementById('zh-pool-count').textContent = zhRemaining;
    boardZh.forEach((entry) => {
      const item = getWordById(entry.id);
      if (!item) return;
      const isSelected = Boolean(selected && selected.side === 'zh' && selected.id === entry.id);
      zhPoolEl.appendChild(createChipElement('zh', item, isSelected, entry.matched));
    });
  }

  function createChipElement(side, item, isSelected, isMatched) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = `word-chip ${side === 'en' ? 'en-chip' : 'zh-chip'}${isSelected ? ' selected' : ''}${isMatched ? ' matched' : ''}`;
    chip.disabled = Boolean(isMatched);
    chip.dataset.side = side;
    chip.dataset.id = item.id;

    if (side === 'en') {
      chip.textContent = item.word;
    } else {
      chip.textContent = item.meaning;
    }

    chip.addEventListener('click', (e) => {
      e.stopPropagation();
      handleBoardChipClick(side, item.id);
    });

    return chip;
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
    const PREVIEW_MAX = 50;
    const frag = document.createDocumentFragment();

    parsed.forEach((item, idx) => {
      const isDup = existingWords.has(item.word.toLowerCase());
      if (isDup) dupCount++;
      if (idx < PREVIEW_MAX) {
        const row = document.createElement('div');
        row.className = 'preview-item';
        row.innerHTML = `<strong>${escapeHtml(item.word)}</strong> <span class="pos-tag">${escapeHtml(item.pos || '—')}</span> <span>${escapeHtml(item.meaning)}</span>${isDup ? '<span class="muted-text">(已存在)</span>' : ''}`;
        frag.appendChild(row);
      }
    });
    previewList.appendChild(frag);

    const previewNote = parsed.length > PREVIEW_MAX ? `（預覽前 ${PREVIEW_MAX} 筆）` : '';
    countText.textContent = `解析成功：${parsed.length} 筆${previewNote}`;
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
    const addedWords = [];
    const now = Date.now();

    parsed.forEach((item, idx) => {
      const key = item.word.toLowerCase();
      if (!existingWords.has(key)) {
        const rec = SRS.createWordRecord(item.word, item.pos, item.meaning, now + idx);
        state.words.push(rec);
        addedWords.push(rec);
        existingWords.add(key);
      }
    });

    saveWords(addedWords);
    showToast(`成功匯入 ${addedWords.length} 筆新單字！`);
    if (addedWords.length > 0) {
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
        <td><div class="word-cell-flex"><strong>${escapeHtml(w.word)}</strong>${renderSpeakBtn(w.word)}</div></td>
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

  function renderSpeakBtn(word) {
    const safeWord = escapeHtml(word);
    return `<button class="btn-speak" data-action="speak" data-word="${safeWord}" type="button" title="發音" aria-label="播放 ${safeWord} 發音"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path><path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path></svg></button>`;
  }

  let cachedVoices = [];
  let speakingBtn = null;
  let speakSeq = 0;
  const sharedAudio = typeof Audio !== 'undefined' ? new Audio() : null;
  if (sharedAudio) {
    sharedAudio.preload = 'auto';
  }
  const dictionaryAudioCache = new Map();

  function refreshSpeechVoices() {
    if ('speechSynthesis' in window) {
      cachedVoices = window.speechSynthesis.getVoices() || [];
    }
  }
  if ('speechSynthesis' in window) {
    refreshSpeechVoices();
    if (typeof window.speechSynthesis.addEventListener === 'function') {
      window.speechSynthesis.addEventListener('voiceschanged', refreshSpeechVoices);
    } else {
      window.speechSynthesis.onvoiceschanged = refreshSpeechVoices;
    }
  }

  function pickEnglishVoice() {
    if (!cachedVoices.length) refreshSpeechVoices();
    const enUS = cachedVoices.filter((v) => /^en[-_]US$/i.test(v.lang));
    const enAll = cachedVoices.filter((v) => /^en([-_]|$)/i.test(v.lang));
    const pool = enUS.length ? enUS : enAll;
    const preferredPatterns = [
      /Natural/i,
      /Online.*Natural/i,
      /Neural/i,
      /Premium/i,
      /Enhanced/i,
      /Google US English/i,
      /Jenny|Aria|Guy|Ava|Zoe|Samantha|Alex/i
    ];
    for (const pattern of preferredPatterns) {
      const match = pool.find((v) => pattern.test(v.name));
      if (match) return match;
    }
    return enUS[0] || enAll[0] || null;
  }

  function pickChineseVoice() {
    if (!cachedVoices.length) refreshSpeechVoices();
    const zhTW = cachedVoices.filter((v) => /^zh[-_](TW|Hant)$/i.test(v.lang));
    const zhAll = cachedVoices.filter((v) => /^zh([-_]|$)/i.test(v.lang));
    const pool = zhTW.length ? zhTW : zhAll;
    const preferredPatterns = [
      /Natural/i,
      /Online.*Natural/i,
      /Neural/i,
      /Google.*國語|Google.*臺灣/i,
      /HsiaoChen|HsiaoYu|YunJhe|Meijia|Yating|HanHan|Zhiwei/i
    ];
    for (const pattern of preferredPatterns) {
      const match = pool.find((v) => pattern.test(v.name));
      if (match) return match;
    }
    return zhTW[0] || zhAll[0] || null;
  }

  function clearSpeakingIndicator() {
    if (speakingBtn) {
      speakingBtn.classList.remove('speaking');
      speakingBtn = null;
    }
  }

  function prefetchDictionaryAudioUrl(word) {
    const key = word.toLowerCase();
    if (dictionaryAudioCache.has(key) || /\s/.test(key)) return;
    dictionaryAudioCache.set(key, null);
    fetch(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(key)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!Array.isArray(data)) return;
        const phonetics = [];
        data.forEach((entry) => {
          if (Array.isArray(entry.phonetics)) phonetics.push(...entry.phonetics);
        });
        const usAudio = phonetics.find((p) => p.audio && /-us\.mp3/i.test(p.audio)) || phonetics.find((p) => p.audio);
        if (usAudio && usAudio.audio) {
          dictionaryAudioCache.set(key, usAudio.audio);
        }
      })
      .catch(() => {});
  }

  let audioCtx = null;
  let activeBufferSource = null;

  function getAudioContext() {
    if (!audioCtx && (window.AudioContext || window.webkitAudioContext)) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      audioCtx = new Ctx();
    }
    if (audioCtx && audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  function unlockSpeechAndAudio() {
    getAudioContext();
    if ('speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined') {
      try {
        const u = new SpeechSynthesisUtterance(' ');
        u.lang = 'zh-TW';
        u.volume = 0.01;
        u.rate = 10;
        window.speechSynthesis.speak(u);
      } catch {}
    }
  }

  async function playBoostedCorsAudio(url, mySeq, onDone) {
    try {
      const ctx = getAudioContext();
      if (!ctx) return false;
      const res = await fetch(url, { mode: 'cors' });
      if (!res.ok || mySeq !== speakSeq) return false;
      const arr = await res.arrayBuffer();
      if (mySeq !== speakSeq) return false;
      const buffer = await ctx.decodeAudioData(arr);
      if (mySeq !== speakSeq) return false;

      if (activeBufferSource) {
        try { activeBufferSource.stop(); } catch {}
        activeBufferSource = null;
      }

      const source = ctx.createBufferSource();
      source.buffer = buffer;

      const gainNode = ctx.createGain();
      gainNode.gain.value = 4.2; // Loud, clear boost for studio dictionary MP3s

      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -3;
      compressor.knee.value = 6;
      compressor.ratio.value = 4;

      source.connect(gainNode);
      gainNode.connect(compressor);
      compressor.connect(ctx.destination);

      activeBufferSource = source;
      source.onended = () => {
        if (activeBufferSource === source) activeBufferSource = null;
        if (mySeq === speakSeq) clearSpeakingIndicator();
        if (onDone) onDone();
      };
      source.start(0);
      return true;
    } catch {
      return false;
    }
  }

  function speakWithNaturalTTS(clean, mySeq, langCode = 'en-US', onDone = null) {
    const finish = (failed = false) => {
      if (mySeq === speakSeq) clearSpeakingIndicator();
      if (failed && mySeq === speakSeq && !onDone) {
        showToast('語音播放失敗，請確認裝置音量或網路連線');
      }
      if (onDone) onDone();
    };
    if (!('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') {
      finish(true);
      return;
    }
    try {
      const needCancel = window.speechSynthesis.speaking || window.speechSynthesis.pending;
      if (needCancel) {
        window.speechSynthesis.cancel();
      }
      if (window.speechSynthesis.paused) {
        window.speechSynthesis.resume();
      }
      const utter = new SpeechSynthesisUtterance(clean);
      utter.lang = langCode;
      utter.volume = 1;
      utter.rate = langCode.startsWith('zh') ? 0.96 : 0.92;
      utter.pitch = 1;
      const voice = langCode.startsWith('zh') ? pickChineseVoice() : pickEnglishVoice();
      if (voice) utter.voice = voice;

      let settled = false;
      const safetyTimer = setTimeout(() => {
        if (!settled) {
          settled = true;
          finish(false);
        }
      }, 5000);

      utter.onend = () => {
        if (settled) return;
        settled = true;
        clearTimeout(safetyTimer);
        finish(false);
      };
      utter.onerror = (ev) => {
        if (settled) return;
        settled = true;
        clearTimeout(safetyTimer);
        const isCancel = ev && (ev.error === 'canceled' || ev.error === 'interrupted');
        finish(!isCancel);
      };

      if (needCancel) {
        setTimeout(() => {
          if (mySeq === speakSeq) window.speechSynthesis.speak(utter);
          else finish(false);
        }, 50);
      } else {
        window.speechSynthesis.speak(utter);
      }
    } catch {
      finish(true);
    }
  }

  function playAudioUrlList(urls, idx, clean, mySeq, langCode = 'en-US', onDone = null) {
    if (mySeq !== speakSeq) {
      if (onDone) onDone();
      return;
    }
    if (!sharedAudio || idx >= urls.length) {
      speakWithNaturalTTS(clean, mySeq, langCode, onDone);
      return;
    }
    const url = urls[idx];

    // Boost volume for CORS-enabled dictionaryapi.dev MP3s
    if (url.includes('dictionaryapi.dev') || url.includes('api.dictionaryapi.dev') || url.includes('media.merriam-webster')) {
      playBoostedCorsAudio(url, mySeq, onDone).then((ok) => {
        if (!ok && mySeq === speakSeq) {
          playAudioUrlList(urls, idx + 1, clean, mySeq, langCode, onDone);
        }
      });
      return;
    }

    let handled = false;
    const nextTry = () => {
      if (handled) return;
      handled = true;
      if (mySeq === speakSeq) {
        playAudioUrlList(urls, idx + 1, clean, mySeq, langCode, onDone);
      } else if (onDone) {
        onDone();
      }
    };
    sharedAudio.volume = 1;
    sharedAudio.onended = () => {
      if (handled) return;
      handled = true;
      if (mySeq === speakSeq) clearSpeakingIndicator();
      if (onDone) onDone();
    };
    sharedAudio.onerror = nextTry;
    sharedAudio.src = url;
    const playPromise = sharedAudio.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(nextTry);
    }
  }

  function buildAudioUrls(clean, lang) {
    if (lang === 'zh') {
      return [
        `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(clean)}&tl=zh-TW&client=tw-ob`
      ];
    }
    const cachedDictUrl = dictionaryAudioCache.get(clean.toLowerCase());
    if (!cachedDictUrl) {
      prefetchDictionaryAudioUrl(clean);
    }
    const urls = [];
    if (cachedDictUrl) urls.push(cachedDictUrl);
    urls.push(`https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(clean)}&type=2`);
    urls.push(`https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(clean)}&tl=en-US&client=tw-ob`);
    return urls;
  }

  function speakWord(rawWord, btnEl) {
    if (isReadingAloud) stopReadAloud(false);
    unlockSpeechAndAudio();
    const clean = String(rawWord || '').replace(/\([^)]*\)/g, '').trim();
    if (!clean) return;

    const mySeq = ++speakSeq;
    clearSpeakingIndicator();
    if (btnEl) {
      btnEl.classList.add('speaking');
      speakingBtn = btnEl;
    }

    if (activeBufferSource) {
      try { activeBufferSource.stop(); } catch {}
      activeBufferSource = null;
    }
    if (sharedAudio) {
      try { sharedAudio.pause(); } catch {}
    }

    const urls = buildAudioUrls(clean, 'en');
    playAudioUrlList(urls, 0, clean, mySeq, 'en-US');
  }

  // ---------- Loop Read-Aloud (Top 50 Urgent Words: EN -> ZH -> EN -> ZH) ----------
  let isReadingAloud = false;
  let readAloudRunId = 0;
  let currentReadingWordId = null;
  let readAloudSleepTimer = null;

  function updateReadAloudUI(index = 0, total = 0, wordText = '') {
    const btn = document.getElementById('btn-urgency-read-aloud');
    if (btn) {
      if (isReadingAloud) {
        btn.classList.add('btn-reading-active');
        btn.textContent = total > 0 ? `停止朗讀 (${index + 1}/${total} · ${wordText})` : '停止朗讀';
      } else {
        btn.classList.remove('btn-reading-active');
        btn.textContent = '朗讀前 50 題';
      }
    }
    document.querySelectorAll('#urgency-table-body tr.reading-row').forEach((tr) => tr.classList.remove('reading-row'));
    if (isReadingAloud && currentReadingWordId) {
      const activeRow = document.querySelector(`#urgency-table-body tr[data-word-id="${currentReadingWordId}"]`);
      if (activeRow) activeRow.classList.add('reading-row');
    }
  }

  function waitMs(ms, runId) {
    return new Promise((resolve) => {
      readAloudSleepTimer = setTimeout(() => {
        readAloudSleepTimer = null;
        resolve(runId === readAloudRunId && isReadingAloud);
      }, ms);
    });
  }

  function playSegmentAsync(rawText, lang, mySeq) {
    const clean = lang === 'zh'
      ? String(rawText || '').replace(/[、；;/]+/g, '，').trim()
      : String(rawText || '').replace(/\([^)]*\)/g, '').trim();
    if (!clean) return Promise.resolve();
    const langCode = lang === 'zh' ? 'zh-TW' : 'en-US';

    // For Mandarin Chinese, use native speechSynthesis (zh-TW) first if available, else audio URL fallback
    if (lang === 'zh' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined') {
      const zhVoice = pickChineseVoice();
      if (zhVoice || cachedVoices.length === 0) {
        return new Promise((resolve) => {
          speakWithNaturalTTS(clean, mySeq, 'zh-TW', resolve);
        });
      }
    }

    const urls = buildAudioUrls(clean, lang);
    return new Promise((resolve) => {
      playAudioUrlList(urls, 0, clean, mySeq, langCode, resolve);
    });
  }

  function stopReadAloud(incrementSeq = true) {
    isReadingAloud = false;
    readAloudRunId++;
    currentReadingWordId = null;
    if (readAloudSleepTimer) {
      clearTimeout(readAloudSleepTimer);
      readAloudSleepTimer = null;
    }
    if (incrementSeq) {
      speakSeq++;
      if (activeBufferSource) {
        try { activeBufferSource.stop(); } catch {}
        activeBufferSource = null;
      }
      if (sharedAudio) {
        try { sharedAudio.pause(); } catch {}
      }
      if ('speechSynthesis' in window) {
        try { window.speechSynthesis.cancel(); } catch {}
      }
      clearSpeakingIndicator();
    }
    updateReadAloudUI();
  }

  async function startReadAloud() {
    const pool = SRS.sortByUrgency(state.words, Date.now()).slice(0, 50);
    if (!pool.length) {
      showToast('目前沒有可朗讀的單字');
      return;
    }

    if (isReadingAloud) stopReadAloud(true);
    unlockSpeechAndAudio();
    isReadingAloud = true;
    const runId = ++readAloudRunId;
    const mySeq = ++speakSeq;

    // Prefetch studio recordings for initial words
    pool.slice(0, 12).forEach((w) => prefetchDictionaryAudioUrl(w.word));

    while (isReadingAloud && runId === readAloudRunId && mySeq === speakSeq) {
      for (let i = 0; i < pool.length; i++) {
        if (!isReadingAloud || runId !== readAloudRunId || mySeq !== speakSeq) break;
        const w = pool[i];
        if (i + 5 < pool.length) prefetchDictionaryAudioUrl(pool[i + 5].word);

        currentReadingWordId = w.id;
        updateReadAloudUI(i, pool.length, w.word);

        // 英文 -> 中文 -> 英文 -> 中文
        await playSegmentAsync(w.word, 'en', mySeq);
        if (!isReadingAloud || runId !== readAloudRunId) break;
        if (!(await waitMs(220, runId))) break;

        await playSegmentAsync(w.meaning, 'zh', mySeq);
        if (!isReadingAloud || runId !== readAloudRunId) break;
        if (!(await waitMs(380, runId))) break;

        await playSegmentAsync(w.word, 'en', mySeq);
        if (!isReadingAloud || runId !== readAloudRunId) break;
        if (!(await waitMs(220, runId))) break;

        await playSegmentAsync(w.meaning, 'zh', mySeq);
        if (!isReadingAloud || runId !== readAloudRunId) break;
        if (!(await waitMs(580, runId))) break;
      }
    }
  }

  function toggleReadAloud() {
    if (isReadingAloud) {
      stopReadAloud(true);
      showToast('已停止朗讀');
    } else {
      startReadAloud();
    }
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
      document.getElementById('mcq-summary-desc').textContent = '已依據作答結果更新艾賓浩斯遺忘曲線排程。';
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
    state.mcq.currentHadWrong = false;
    state.mcq.questionStartedAt = Date.now();

    document.getElementById('mcq-progress-text').textContent = `第 ${index + 1} / ${items.length} 題`;
    document.getElementById('mcq-score-text').textContent = `答對 ${score} 題`;
    document.getElementById('mcq-progress-bar').style.width = `${Math.round((index / items.length) * 100)}%`;

    const dirEl = document.getElementById('mcq-q-direction');
    const promptEl = document.getElementById('mcq-q-prompt');
    if (dir === 'en-to-zh') {
      dirEl.textContent = '看英文，選出正確的中文意思';
      promptEl.textContent = current.word;
    } else {
      dirEl.textContent = '看中文，選出正確的英文單字';
      promptEl.textContent = current.meaning;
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

      const labelText = dir === 'en-to-zh' ? opt.meaning : opt.word;

      btn.innerHTML = `<span class="mcq-option-key">${keys[i]}</span><span>${escapeHtml(labelText)}</span>`;
      btn.addEventListener('click', () => handleMcqAnswer(opt.id, current.id, btn));
      optionsEl.appendChild(btn);
    });

    document.getElementById('mcq-feedback').classList.add('hidden');
    document.getElementById('btn-mcq-next').classList.add('hidden');
  }

  function handleMcqAnswer(chosenId, correctId, clickedBtn) {
    if (state.mcq.answered) return;

    const now = Date.now();
    const isCorrect = chosenId === correctId;
    const wordIdx = state.words.findIndex((w) => w.id === correctId);
    let currentWord = state.mcq.items[state.mcq.index];

    if (!isCorrect) {
      // Wrong: record error in SRS, flash brief red border, stay on the same question
      if (wordIdx !== -1) {
        currentWord = SRS.recordAnswer(state.words[wordIdx], false, now);
        state.words[wordIdx] = currentWord;
        saveWords([currentWord]);
      }
      if (!state.mcq.currentHadWrong && currentWord) {
        state.mcq.wrongWords.push(currentWord);
      }
      state.mcq.currentHadWrong = true;

      if (clickedBtn) {
        clickedBtn.classList.remove('flash-wrong');
        void clickedBtn.offsetWidth;
        clickedBtn.classList.add('flash-wrong');
        setTimeout(() => {
          clickedBtn.classList.remove('flash-wrong');
        }, 450);
      }
      return;
    }

    // Correct: lock question, update SRS, highlight green briefly, then auto-advance
    state.mcq.answered = true;
    const deltaMs = state.mcq.questionStartedAt ? Math.max(0, now - state.mcq.questionStartedAt) : 0;
    const quality = (state.mcq.currentHadWrong || deltaMs > 6500) ? 'hesitant' : 'fluent';

    if (wordIdx !== -1) {
      currentWord = SRS.recordAnswer(state.words[wordIdx], true, now, { quality });
      state.words[wordIdx] = currentWord;
      saveWords([currentWord]);
    }
    if (!state.mcq.currentHadWrong) {
      state.mcq.score++;
    }

    document.querySelectorAll('#mcq-options .mcq-option').forEach((btn) => {
      btn.disabled = true;
      if (btn.dataset.id === correctId) {
        btn.classList.add('correct');
      }
    });

    document.getElementById('mcq-score-text').textContent = `答對 ${state.mcq.score} 題`;

    setTimeout(() => {
      state.mcq.index++;
      renderMcq();
    }, 280);
  }

  function handleMcqDontKnow() {
    if (state.mcq.answered || !state.mcq.items.length || state.mcq.index >= state.mcq.items.length) return;
    state.mcq.answered = true;

    const now = Date.now();
    const current = state.mcq.items[state.mcq.index];
    const wordIdx = state.words.findIndex((w) => w.id === current.id);
    let updatedWord = current;

    if (wordIdx !== -1) {
      updatedWord = SRS.recordAnswer(state.words[wordIdx], false, now);
      state.words[wordIdx] = updatedWord;
      saveWords([updatedWord]);
    }
    if (!state.mcq.currentHadWrong && updatedWord) {
      state.mcq.wrongWords.push(updatedWord);
    }

    document.querySelectorAll('#mcq-options .mcq-option').forEach((btn) => {
      btn.disabled = true;
      if (btn.dataset.id === current.id) {
        btn.classList.add('correct');
      }
    });

    setTimeout(() => {
      state.mcq.index++;
      renderMcq();
    }, 350);
  }

  // ---------- Urgency Minimalist List ----------
  function renderUrgencyTab(resetLimit = true) {
    if (resetLimit) state.urgencyLimit = 80;
    const sorted = SRS.sortByUrgency(state.words, Date.now());
    const search = state.urgencySearch.trim().toLowerCase();
    const filtered = search
      ? sorted.filter((w) => {
          const hay = `${w.word} ${w.pos || ''} ${w.meaning}`.toLowerCase();
          return hay.includes(search);
        })
      : sorted;

    const examples = loadExamplesMap();
    document.getElementById('urgency-total-count').textContent = search
      ? `${filtered.length} / ${sorted.length} 筆`
      : `${sorted.length} 筆`;

    const tbody = document.getElementById('urgency-table-body');
    tbody.innerHTML = '';

    const loadMoreWrap = document.getElementById('urgency-load-more-wrap');
    const loadMoreBtn = document.getElementById('btn-urgency-load-more');

    if (!filtered.length) {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td colspan="4" style="text-align:center;color:var(--text-muted);padding:24px;">${sorted.length ? '沒有符合搜尋條件的單字' : '目前字庫中沒有單字'}</td>`;
      tbody.appendChild(tr);
      loadMoreWrap.classList.add('hidden');
      return;
    }

    const visible = filtered.slice(0, state.urgencyLimit);
    const frag = document.createDocumentFragment();
    visible.forEach((w) => {
      const ex = examples[String(w.word || '').trim().toLowerCase()];
      const exHtml = ex
        ? `<div class="urgency-example-line"><div>${escapeHtml(ex.en)}</div><div class="urgency-example-zh">${escapeHtml(ex.zh)}</div></div>`
        : '';
      const tr = document.createElement('tr');
      tr.dataset.wordId = w.id;
      if (isReadingAloud && currentReadingWordId === w.id) {
        tr.classList.add('reading-row');
      }
      tr.innerHTML = `
        <td><div class="word-cell-flex"><strong>${escapeHtml(w.word)}</strong>${renderSpeakBtn(w.word)}</div>${exHtml}</td>
        <td>${w.pos ? `<span class="pos-tag">${escapeHtml(w.pos)}</span>` : '—'}</td>
        <td>${escapeHtml(w.meaning)}</td>
        <td style="white-space:nowrap;">
          <button class="btn btn-ghost btn-sm text-danger" data-action="delete" data-id="${w.id}" type="button">刪除</button>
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
    document.getElementById('btn-quiz-dont-know').addEventListener('click', () => {
      if (state.quiz.isReplacing || !state.quiz.boardEn.length) return;
      const now = Date.now();
      const size = parseInt(document.getElementById('select-quiz-size').value, 10) || 6;
      const mode = document.getElementById('select-quiz-mode').value;

      const currentIds = new Set(state.quiz.boardEn.map((e) => e.id));
      const changedWords = [];

      state.quiz.boardEn.forEach((entry) => {
        if (!entry.matched) {
          const wordIdx = state.words.findIndex((w) => w.id === entry.id);
          if (wordIdx !== -1) {
            state.words[wordIdx] = SRS.recordAnswer(state.words[wordIdx], false, now);
            changedWords.push(state.words[wordIdx]);
          }
        }
      });

      if (changedWords.length > 0) {
        saveWords(changedWords);
      }

      const differentPool = state.words.filter((w) => !currentIds.has(w.id));
      let nextSelected = SRS.selectQuizWords(differentPool, size, mode, now).selected;
      if (nextSelected.length < size && state.words.length > nextSelected.length) {
        const usedIds = new Set(nextSelected.map((w) => w.id));
        const fallback = SRS.selectQuizWords(state.words.filter((w) => !usedIds.has(w.id)), size - nextSelected.length, mode, now).selected;
        nextSelected = nextSelected.concat(fallback);
      }

      state.quiz.items = nextSelected;
      state.quiz.boardEn = shuffle(nextSelected).map((w) => ({ id: w.id, matched: false, unselectedRounds: 0 }));
      state.quiz.boardZh = shuffle(nextSelected).map((w) => ({ id: w.id, matched: false }));
      state.quiz.selected = null;
      state.quiz.matchedBatchIds = [];
      state.quiz.lastActionAt = now;
      state.quiz.isReplacing = false;

      renderQuiz();
      if (changedWords.length > 0) {
        showToast(`已將 ${changedWords.length} 個未選單字記入遺忘曲線，並換上新單字！`);
      }
    });
    document.getElementById('btn-mcq-dont-know').addEventListener('click', handleMcqDontKnow);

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
      const addedMap = {};
      let count = 0;
      raw.split(/\r?\n/).forEach((line) => {
        const cleaned = line.trim().replace(/^[\d]+[.)、\s]+/, '').replace(/^[-*•]\s+/, '');
        if (!cleaned || !cleaned.includes('|')) return;
        const parts = cleaned.replace(/^\|+|\|+$/g, '').split('|').map((s) => s.trim());
        if (parts.length >= 3 && parts[0] && parts[1] && parts[2]) {
          const key = parts[0].toLowerCase();
          const entry = { en: parts[1], zh: parts.slice(2).join(' ') };
          map[key] = entry;
          addedMap[key] = entry;
          count++;
        }
      });
      if (!count) {
        showToast('未解析到有效例句，請確認格式為：英文 | 英文例句 | 中文翻譯');
        return;
      }
      saveExamplesMap(map, addedMap);
      document.getElementById('urgency-example-input').value = '';
      document.getElementById('urgency-example-box').classList.add('hidden');
      renderUrgencyTab();
      showToast(`已套用 ${count} 筆例句到急迫度清單！`);
    });

    document.getElementById('btn-clear-examples').addEventListener('click', () => {
      localStorage.removeItem(EXAMPLES_STORAGE_KEY);
      if (window.FirebaseSync && window.FirebaseSync.getCurrentUser()) {
        window.FirebaseSync.clearAllExamplesFromCloud();
      }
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

    let urgencySearchTimer = null;
    document.getElementById('urgency-search').addEventListener('input', (e) => {
      state.urgencySearch = e.target.value;
      clearTimeout(urgencySearchTimer);
      urgencySearchTimer = setTimeout(() => renderUrgencyTab(), 180);
    });

    document.getElementById('btn-review-load-more').addEventListener('click', () => {
      state.reviewLimit += 80;
      renderReviewTab(false);
    });

    document.getElementById('btn-urgency-load-more').addEventListener('click', () => {
      state.urgencyLimit += 80;
      renderUrgencyTab(false);
    });

    function deleteWordById(id, clickedBtn) {
      state.words = state.words.filter((w) => w.id !== id);
      saveWords(false);
      if (window.FirebaseSync && window.FirebaseSync.getCurrentUser()) {
        window.FirebaseSync.deleteWordFromCloud(id);
      }

      // Remove only the clicked row from DOM to prevent table rebuild jitter
      if (clickedBtn) {
        const tr = clickedBtn.closest('tr');
        if (tr) tr.remove();
      }

      // Update counts without full table rebuild on the active tab
      if (state.activeTab === 'urgency') {
        const search = state.urgencySearch.trim().toLowerCase();
        const total = state.words.length;
        const filteredCount = search
          ? state.words.filter((w) => `${w.word} ${w.pos || ''} ${w.meaning}`.toLowerCase().includes(search)).length
          : total;
        document.getElementById('urgency-total-count').textContent = search
          ? `${filteredCount} / ${total} 筆`
          : `${total} 筆`;
        if (filteredCount === 0) renderUrgencyTab(false);
      } else if (state.activeTab === 'review') {
        renderReviewTab(false);
      }

      startQuizRound();
      showToast('已刪除該單字');
    }

    document.getElementById('urgency-table-body').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;
      if (action === 'speak') {
        speakWord(btn.dataset.word, btn);
      } else if (action === 'delete') {
        deleteWordById(btn.dataset.id, btn);
      }
    });

    document.getElementById('review-table-body').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-action]');
      if (!btn) return;
      const id = btn.dataset.id;
      const action = btn.dataset.action;
      if (action === 'speak') {
        speakWord(btn.dataset.word, btn);
      } else if (action === 'delete') {
        deleteWordById(id, btn);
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

    function clearAllWords() {
      if (!state.words.length) {
        showToast('目前字庫已經是空的');
        return;
      }
      if (!confirm(`確定要刪除全部 ${state.words.length} 個單字與學習紀錄嗎？此動作無法復原，建議先匯出備份。`)) return;
      if (isReadingAloud) stopReadAloud(true);
      state.words = [];
      saveWords(false);
      if (window.FirebaseSync && window.FirebaseSync.getCurrentUser()) {
        window.FirebaseSync.clearAllWordsFromCloud();
      }
      renderReviewTab();
      renderUrgencyTab();
      startQuizRound();
      showToast('已刪除全部單字');
    }

    document.getElementById('btn-clear-all-words').addEventListener('click', clearAllWords);
    document.getElementById('btn-urgency-clear-all-words').addEventListener('click', clearAllWords);
    const readAloudBtn = document.getElementById('btn-urgency-read-aloud');
    if (readAloudBtn) {
      readAloudBtn.addEventListener('click', toggleReadAloud);
    }

    const autoDeleteSelect = document.getElementById('urgency-auto-delete-level');
    if (autoDeleteSelect) {
      const savedLevel = getAutoDeleteLevel();
      autoDeleteSelect.value = savedLevel !== null ? String(savedLevel) : '';
      autoDeleteSelect.addEventListener('change', (e) => {
        const val = e.target.value;
        const prevLevel = getAutoDeleteLevel();
        if (val === '') {
          setAutoDeleteLevel('');
          showToast('已關閉達標自動刪除');
          return;
        }
        const targetLevel = parseInt(val, 10);
        if (!Number.isInteger(targetLevel) || targetLevel < 0 || targetLevel > 6) return;

        const matching = state.words.filter((w) => !w.isNew && (w.level || 0) >= targetLevel);
        if (matching.length > 0) {
          if (!confirm(`目前有 ${matching.length} 個單字已達到 Lv.${targetLevel}，確定立即從單字庫中刪除，並在之後達標時自動移除嗎？`)) {
            autoDeleteSelect.value = prevLevel !== null ? String(prevLevel) : '';
            return;
          }
          const removeIds = new Set(matching.map((w) => w.id));
          state.words = state.words.filter((w) => !removeIds.has(w.id));
          setAutoDeleteLevel(targetLevel);
          saveWords(false);
          if (window.FirebaseSync && window.FirebaseSync.getCurrentUser()) {
            matching.forEach((w) => window.FirebaseSync.deleteWordFromCloud(w.id));
          }
          renderUrgencyTab();
          renderReviewTab();
          startQuizRound();
          showToast(`已刪除 ${matching.length} 個達 Lv.${targetLevel} 單字，並開啟自動刪除`);
        } else {
          setAutoDeleteLevel(targetLevel);
          showToast(`已設定：達到 Lv.${targetLevel} 的單字將自動從字庫刪除`);
        }
      });
    }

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

    const PDF_ARRANGED_KEY = 'vocab_match_srs_pdf_arranged_v1';
    let currentPdfPool = [];

    function loadPdfArrangedGroups() {
      try {
        const raw = localStorage.getItem(PDF_ARRANGED_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) return parsed;
        }
      } catch (_) {}
      return null;
    }

    function savePdfArrangedGroups(groups) {
      localStorage.setItem(PDF_ARRANGED_KEY, JSON.stringify(groups));
    }

    function renderPdfGroupTbody(groupItems, ex, isPageTwoStart) {
      const tdEnStyle = 'border:1px solid #18181b;padding:1px 3px;width:13%;vertical-align:middle;white-space:nowrap;color:#000;';
      const tdZhStyle = 'border:1px solid #18181b;padding:1px 3px;width:20.33%;vertical-align:middle;white-space:nowrap;color:#000;';
      const tdSentEnStyle = 'border:1px solid #18181b;padding:1.5px 4px;height:14px;vertical-align:middle;white-space:nowrap;color:#000;';
      const tdSentZhStyle = 'border:1px solid #18181b;border-bottom:1.5px solid #18181b;padding:1.5px 4px;height:14px;vertical-align:middle;white-space:nowrap;color:#000;';

      let wordCells = '';
      for (let j = 0; j < 3; j++) {
        const item = groupItems[j];
        if (item) {
          const zhText = item.pos ? `${item.pos} ${item.meaning}` : item.meaning;
          wordCells += `<td class="col-en" style="${tdEnStyle}">${escapeHtml(item.word)}</td><td class="col-zh" style="${tdZhStyle}">${escapeHtml(zhText)}</td>`;
        } else {
          wordCells += `<td class="col-en" style="${tdEnStyle}"></td><td class="col-zh" style="${tdZhStyle}"></td>`;
        }
      }

      const cls = isPageTwoStart ? 'pdf-group pdf-page-break' : 'pdf-group';
      return `
        <tbody class="${cls}" style="break-inside:avoid;page-break-inside:avoid;">
          <tr>${wordCells}</tr>
          <tr><td colspan="6" class="pdf-sentence-en" style="${tdSentEnStyle}">${ex && ex.en ? escapeHtml(ex.en) : '&nbsp;'}</td></tr>
          <tr><td colspan="6" class="pdf-sentence-zh" style="${tdSentZhStyle}">${ex && ex.zh ? escapeHtml(ex.zh) : '&nbsp;'}</td></tr>
        </tbody>
      `;
    }

    function fitSingleLineCells(tableEl) {
      const cells = tableEl.querySelectorAll('td');
      cells.forEach((td) => {
        let pt = 7.0;
        td.style.fontSize = pt + 'pt';
        // Shrink font size gently if content exceeds cell width so it never wraps or gets clipped
        while (td.scrollWidth > td.clientWidth + 1 && pt > 4.2) {
          pt = Math.round((pt - 0.3) * 10) / 10;
          td.style.fontSize = pt + 'pt';
        }
      });
    }

    function buildTwoPagePdfHtml(top200) {
      const arranged = loadPdfArrangedGroups();
      const candidateGroups = [];

      if (arranged && arranged.length > 0) {
        const wordMap = new Map(state.words.map((w) => [w.word.trim().toLowerCase(), w]));
        arranged.forEach((grp) => {
          const groupItems = (grp.words || []).map((wStr) => {
            const found = wordMap.get(String(wStr || '').trim().toLowerCase());
            return found || (wStr ? { word: wStr, pos: '', meaning: '' } : null);
          });
          candidateGroups.push({ items: groupItems, ex: { en: grp.en, zh: grp.zh } });
        });
      } else {
        for (let i = 0; i < top200.length; i += 3) {
          candidateGroups.push({
            items: [top200[i], top200[i + 1], top200[i + 2]],
            ex: null
          });
        }
      }

      // Measure offscreen at exact A4 printable width (196mm ≈ 740px) and pack up to 2 full pages
      const measurer = document.createElement('div');
      measurer.style.cssText = 'position:fixed;left:-9999px;top:0;width:740px;visibility:hidden;background:#fff;';
      measurer.innerHTML = `<table class="pdf-grid-table" style="width:100%;border-collapse:collapse;table-layout:fixed;font-size:7pt;line-height:1.2;color:#000;"></table>`;
      document.body.appendChild(measurer);
      const table = measurer.firstElementChild;

      // A4 usable height: 297mm - 14mm = 283mm ≈ 1068px; keep 1035px safety margin per page
      const PAGE_MAX_PX = 1035;
      let pageNum = 1;
      let pageStartHeight = 0;
      let pageTwoStartIdx = -1;
      const acceptedGroups = [];

      for (let idx = 0; idx < candidateGroups.length; idx++) {
        const grp = candidateGroups[idx];
        const tmp = document.createElement('table');
        tmp.innerHTML = renderPdfGroupTbody(grp.items, grp.ex, false);
        const tbody = tmp.firstElementChild;
        table.appendChild(tbody);
        fitSingleLineCells(tbody);

        const currentPageHeight = table.offsetHeight - pageStartHeight;
        if (currentPageHeight > PAGE_MAX_PX) {
          if (pageNum === 1 && acceptedGroups.length > 0) {
            // Move this group to start Page 2
            pageNum = 2;
            pageTwoStartIdx = acceptedGroups.length;
            pageStartHeight = table.offsetHeight - tbody.offsetHeight;
            const page2Height = table.offsetHeight - pageStartHeight;
            if (page2Height > PAGE_MAX_PX) {
              table.removeChild(tbody);
              break;
            }
          } else {
            // Page 2 is full -> stop here!
            table.removeChild(tbody);
            break;
          }
        }
        acceptedGroups.push(grp);
      }

      document.body.removeChild(measurer);

      let finalHtml = '';
      acceptedGroups.forEach((grp, idx) => {
        finalHtml += renderPdfGroupTbody(grp.items, grp.ex, idx === pageTwoStartIdx);
      });

      const totalWordsRendered = acceptedGroups.reduce(
        (sum, g) => sum + g.items.filter(Boolean).length,
        0
      );

      return {
        html: `
          <div class="pdf-grid-wrap" style="width:100%;background:#fff;color:#000;">
            <table class="pdf-grid-table" style="width:100%;border-collapse:collapse;table-layout:fixed;font-size:7pt;line-height:1.2;color:#000;">
              ${finalHtml}
            </table>
          </div>
        `,
        groupCount: acceptedGroups.length,
        wordCount: totalWordsRendered,
        pageCount: pageTwoStartIdx !== -1 ? 2 : 1
      };
    }

    function refreshPdfPreview() {
      const now = Date.now();
      currentPdfPool = SRS.sortByUrgency(state.words, now).slice(0, 200);
      const { html, groupCount, wordCount, pageCount } = buildTwoPagePdfHtml(currentPdfPool);

      const printEl = document.getElementById('print-sheet');
      const previewEl = document.getElementById('pdf-preview-body');
      printEl.innerHTML = html;
      previewEl.innerHTML = html;

      fitSingleLineCells(printEl.querySelector('table'));
      fitSingleLineCells(previewEl.querySelector('table'));

      const subEl = document.getElementById('pdf-modal-subtitle');
      if (subEl) {
        subEl.textContent = `單行不換行、不切字，目前排入 ${groupCount} 組（${wordCount} 字），共 ${pageCount} 頁 A4。`;
      }
    }

    // Export / Print PDF: up to 200 words, packed cleanly into max 2 A4 pages
    document.getElementById('btn-export-backup').addEventListener('click', () => {
      if (!state.words.length) {
        showToast('目前字庫中沒有單字可以匯出');
        return;
      }
      document.getElementById('pdf-modal').classList.remove('hidden');
      refreshPdfPreview();
    });

    document.getElementById('btn-copy-pdf-prompt').addEventListener('click', async () => {
      if (!currentPdfPool.length) {
        showToast('目前沒有可造句的單字');
        return;
      }
      const wordListLines = currentPdfPool
        .map((w, idx) => `${idx + 1}. ${w.word}${w.pos ? ' (' + w.pos + ')' : ''} - ${w.meaning}`)
        .join('\n');

      const promptText = `以下是需要複習的 ${currentPdfPool.length} 個英文單字。請你「自由重新排列與分組」，每 3 個單字配成一組（盡量挑選語意關聯或容易串聯的 3 個單字放同一組，每個單字只使用一次且不要遺漏）。\n\n接著為每一組造「1 個自然通順的英文例句」，句子中必須同時包含該組的全部 3 個單字（可依文法調整時態或單複數），並附上繁體中文翻譯。\n（提示：為了列印時能單行完整顯示不換行，每句英文例句請盡量精簡在 12～18 個字以內，中文翻譯也請精簡自然。）\n\n請嚴格遵守以下輸出格式，不要加入多餘說明、編號或 Markdown 符號，每一行一組，使用半形直線符號「|」分隔五個欄位：\n\n英文單字1 | 英文單字2 | 英文單字3 | 包含這三個單字的英文例句 | 繁體中文翻譯\n\n輸出範例：\ninevitable | resilient | allocate | Although the crisis seemed inevitable, our resilient team managed to allocate resources wisely. | 雖然危機看似不可避免，但我們堅韌的團隊仍設法明智地分配資源。\n\n待分組造句單字清單（共 ${currentPdfPool.length} 個）：\n${wordListLines}`;

      try {
        await navigator.clipboard.writeText(promptText);
        showToast(`已複製 ${currentPdfPool.length} 字 AI 自由分組造句提示詞！`);
      } catch (_) {
        showToast('複製失敗，請確認瀏覽器剪貼簿權限');
      }
    });

    document.getElementById('btn-toggle-pdf-examples').addEventListener('click', () => {
      document.getElementById('pdf-example-box').classList.toggle('hidden');
    });

    document.getElementById('btn-apply-pdf-examples').addEventListener('click', () => {
      const raw = document.getElementById('pdf-example-input').value.trim();
      if (!raw) {
        showToast('請先貼上 AI 回傳的結果');
        return;
      }

      const arranged = [];
      raw.split(/\r?\n/).forEach((line) => {
        const cleaned = line.trim().replace(/^[\d]+[.)、\s]+/, '').replace(/^[-*•]\s+/, '');
        if (!cleaned || !cleaned.includes('|')) return;
        const parts = cleaned.replace(/^\|+|\|+$/g, '').split('|').map((s) => s.trim());

        if (parts.length >= 5 && parts[0] && parts[3] && parts[4]) {
          arranged.push({
            words: [parts[0], parts[1], parts[2]],
            en: parts[3],
            zh: parts.slice(4).join(' ')
          });
        }
      });

      if (!arranged.length) {
        showToast('未解析到有效格式，請確認每行格式為：英文1 | 英文2 | 英文3 | 英文例句 | 中文翻譯');
        return;
      }

      savePdfArrangedGroups(arranged);
      document.getElementById('pdf-example-input').value = '';
      document.getElementById('pdf-example-box').classList.add('hidden');
      refreshPdfPreview();
      showToast(`已套用 AI 分組與例句（自動排滿兩頁 A4）！`);
    });

    document.getElementById('btn-clear-pdf-examples').addEventListener('click', () => {
      localStorage.removeItem(PDF_ARRANGED_KEY);
      refreshPdfPreview();
      showToast('已清除並恢復預設排序');
    });

    document.getElementById('btn-pdf-system-print').addEventListener('click', () => {
      const today = new Date().toISOString().slice(0, 10);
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
    getExamples: () => loadExamplesMap(),
    applyCloudExamples: (cloudMap) => {
      if (!cloudMap || typeof cloudMap !== 'object') return;
      saveExamplesMap(cloudMap, false);
      if (state.activeTab === 'urgency') renderUrgencyTab(false);
    },
    applyCloudWords: (cloudWords) => {
      if (!Array.isArray(cloudWords)) return;
      state.words = cloudWords;
      saveWords(false);
      // Do not wipe an in-progress matching session
      const quizUntouched = !state.quiz.selected && state.quiz.sessionMatchedCount === 0 && state.quiz.sessionWrongCount === 0;
      if (!state.quiz.boardEn.length || quizUntouched) {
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

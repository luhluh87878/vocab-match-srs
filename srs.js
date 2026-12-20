/* Ebbinghaus Forgetting Curve & Spaced Repetition Engine */
(function (global) {
  'use strict';

  // Memory stages: index = level (0 to 6)
  // Intervals in minutes for level 0, then days for levels 1..6
  const STAGES = [
    { level: 0, label: 'Lv.0 待加強', intervalMs: 10 * 60 * 1000, stabilityHours: 6, desc: '10 分鐘後' },
    { level: 1, label: 'Lv.1 初記', intervalMs: 1 * 24 * 60 * 60 * 1000, stabilityHours: 24, desc: '1 天後' },
    { level: 2, label: 'Lv.2 短期', intervalMs: 3 * 24 * 60 * 60 * 1000, stabilityHours: 72, desc: '3 天後' },
    { level: 3, label: 'Lv.3 鞏固', intervalMs: 7 * 24 * 60 * 60 * 1000, stabilityHours: 168, desc: '7 天後' },
    { level: 4, label: 'Lv.4 熟練', intervalMs: 15 * 24 * 60 * 60 * 1000, stabilityHours: 360, desc: '15 天後' },
    { level: 5, label: 'Lv.5 長期', intervalMs: 30 * 24 * 60 * 60 * 1000, stabilityHours: 720, desc: '30 天後' },
    { level: 6, label: 'Lv.6 永久', intervalMs: 60 * 24 * 60 * 60 * 1000, stabilityHours: 1440, desc: '60 天後' }
  ];

  function createWordRecord(word, pos, meaning, now = Date.now()) {
    return {
      id: 'w_' + Math.random().toString(36).slice(2, 10) + '_' + now.toString(36),
      word: String(word || '').trim(),
      pos: String(pos || '').trim(),
      meaning: String(meaning || '').trim(),
      level: 0,
      isNew: true,
      correctCount: 0,
      wrongCount: 0,
      streak: 0,
      createdAt: now,
      lastReviewedAt: null,
      nextReviewAt: now, // New words are immediately available
      updatedAt: now
    };
  }

  // Estimate Ebbinghaus memory retention R = e^(-t / S) in [0, 100]
  function getRetentionPercent(item, now = Date.now()) {
    if (item.isNew || !item.lastReviewedAt) {
      return 0;
    }
    const elapsedHours = Math.max(0, (now - item.lastReviewedAt) / (1000 * 60 * 60));
    const stage = STAGES[Math.min(item.level || 0, STAGES.length - 1)];
    const stability = stage.stabilityHours;
    const retention = Math.exp(-elapsedHours / stability) * 100;
    return Math.max(1, Math.min(100, Math.round(retention)));
  }

  function isDue(item, now = Date.now()) {
    if (item.isNew) return false;
    return (item.nextReviewAt || 0) <= now;
  }

  function isWeak(item) {
    return !item.isNew && (item.level === 0 || item.wrongCount > item.correctCount);
  }

  // Update SRS state after a matching quiz answer
  // meta.quality: 'fluent' (default) | 'hesitant' (elimination / slow / edited)
  function recordAnswer(item, isCorrect, now = Date.now(), meta = {}) {
    const updated = Object.assign({}, item);
    updated.isNew = false;
    updated.lastReviewedAt = now;
    updated.updatedAt = now;

    if (isCorrect) {
      updated.correctCount = (updated.correctCount || 0) + 1;
      if (meta && meta.quality === 'hesitant') {
        updated.streak = 0;
        const currentLevel = item.isNew ? 0 : (updated.level || 0);
        updated.level = currentLevel >= 2 ? currentLevel - 1 : 0;
        const hesitantIntervalMs = updated.level === 0
          ? 2 * 60 * 60 * 1000 // 2 hours for Lv.0 hesitant
          : STAGES[updated.level].intervalMs;
        updated.nextReviewAt = now + hesitantIntervalMs;
      } else {
        updated.streak = (updated.streak || 0) + 1;
        const nextLevel = Math.min(STAGES.length - 1, (updated.level || 0) + 1);
        updated.level = item.isNew ? 1 : nextLevel;
        updated.nextReviewAt = now + STAGES[updated.level].intervalMs;
      }
    } else {
      updated.wrongCount = (updated.wrongCount || 0) + 1;
      updated.streak = 0;
      updated.level = 0;
      updated.nextReviewAt = now + STAGES[0].intervalMs;
    }

    return updated;
  }

  function formatRelativeDue(item, now = Date.now()) {
    if (item.isNew) return '尚未測驗';
    const diff = (item.nextReviewAt || 0) - now;
    if (diff <= 0) {
      const overdueHours = Math.floor(Math.abs(diff) / (1000 * 60 * 60));
      if (overdueHours < 1) return '現在到期';
      if (overdueHours < 24) return `已逾期 ${overdueHours} 小時`;
      return `已逾期 ${Math.floor(overdueHours / 24)} 天`;
    }
    const mins = Math.ceil(diff / (1000 * 60));
    if (mins < 60) return `${mins} 分鐘後`;
    const hours = Math.ceil(diff / (1000 * 60 * 60));
    if (hours < 24) return `${hours} 小時後`;
    const days = Math.ceil(diff / (1000 * 60 * 60 * 24));
    return `${days} 天後`;
  }

  // Select words for the next quiz round using the forgetting curve
  function selectQuizWords(words, count, mode = 'srs', now = Date.now()) {
    if (!words.length) return { selected: [], dueCount: 0, newCount: 0, fillerCount: 0 };

    const dueList = words
      .filter((w) => isDue(w, now))
      .sort((a, b) => {
        // Priority: lower retention first, then more overdue
        const retDiff = getRetentionPercent(a, now) - getRetentionPercent(b, now);
        if (retDiff !== 0) return retDiff;
        return (a.nextReviewAt || 0) - (b.nextReviewAt || 0);
      });

    const newList = words.filter((w) => w.isNew);
    const weakList = words
      .filter((w) => isWeak(w))
      .sort((a, b) => (b.wrongCount - a.wrongCount) || (getRetentionPercent(a, now) - getRetentionPercent(b, now)));

    let selected = [];
    let dueCount = 0;
    let newCount = 0;
    let fillerCount = 0;

    if (mode === 'due_only') {
      selected = dueList.slice(0, count);
      dueCount = selected.length;
    } else if (mode === 'weak') {
      selected = weakList.slice(0, count);
      dueCount = selected.length;
    } else if (mode === 'random') {
      const shuffled = words.slice().sort(() => Math.random() - 0.5);
      selected = shuffled.slice(0, count);
      fillerCount = selected.length;
    } else {
      // Default 'srs': Due -> New -> Lowest retention
      for (const w of dueList) {
        if (selected.length >= count) break;
        selected.push(w);
        dueCount++;
      }
      for (const w of newList) {
        if (selected.length >= count) break;
        selected.push(w);
        newCount++;
      }
      if (selected.length < count) {
        const usedIds = new Set(selected.map((w) => w.id));
        const remaining = words
          .filter((w) => !usedIds.has(w.id))
          .sort((a, b) => getRetentionPercent(a, now) - getRetentionPercent(b, now));
        for (const w of remaining) {
          if (selected.length >= count) break;
          selected.push(w);
          fillerCount++;
        }
      }
    }

    return { selected, dueCount, newCount, fillerCount };
  }

  // Higher score = more urgently needs review
  function getUrgencyScore(item, now = Date.now()) {
    if (!item.isNew && isDue(item, now)) {
      // Overdue/due: 1000+ base, plus retention deficit and wrong penalty
      const retention = getRetentionPercent(item, now);
      const overdueHours = Math.max(0, (now - (item.nextReviewAt || now)) / (1000 * 60 * 60));
      return 1000 + (100 - retention) * 3 + Math.min(500, overdueHours * 2) + (item.wrongCount || 0) * 15;
    }
    if (!item.isNew && item.level === 0) {
      return 800 + (100 - getRetentionPercent(item, now)) + (item.wrongCount || 0) * 15;
    }
    if (item.isNew) {
      return 600;
    }
    // Future scheduled: lower retention / sooner due = higher urgency
    const retention = getRetentionPercent(item, now);
    const hoursUntilDue = Math.max(0, ((item.nextReviewAt || now) - now) / (1000 * 60 * 60));
    return Math.max(0, 500 - Math.min(400, hoursUntilDue) + (100 - retention));
  }

  function sortByUrgency(words, now = Date.now()) {
    return words.slice().sort((a, b) => getUrgencyScore(b, now) - getUrgencyScore(a, now));
  }

  global.SRS = {
    STAGES,
    createWordRecord,
    getRetentionPercent,
    isDue,
    isWeak,
    recordAnswer,
    formatRelativeDue,
    selectQuizWords,
    getUrgencyScore,
    sortByUrgency
  };
})(window);

/* Ebbinghaus Forgetting Curve & Spaced Repetition Engine */
(function (global) {
  'use strict';

  // Fine-grained Ebbinghaus + SM-2 Hybrid Engine
  const STAGES = [
    { level: 0, label: 'Lv.0 待加強', intervalMs: 10 * 60 * 1000, stabilityHours: 4, desc: '10 分鐘後' },
    { level: 1, label: 'Lv.1 初記', intervalMs: 12 * 60 * 60 * 1000, stabilityHours: 16, desc: '12 小時～1 天' },
    { level: 2, label: 'Lv.2 短期', intervalMs: 2 * 24 * 60 * 60 * 1000, stabilityHours: 54, desc: '2～4 天' },
    { level: 3, label: 'Lv.3 鞏固', intervalMs: 5 * 24 * 60 * 60 * 1000, stabilityHours: 140, desc: '5～10 天' },
    { level: 4, label: 'Lv.4 熟練', intervalMs: 12 * 24 * 60 * 60 * 1000, stabilityHours: 320, desc: '12～24 天' },
    { level: 5, label: 'Lv.5 長期', intervalMs: 26 * 24 * 60 * 60 * 1000, stabilityHours: 680, desc: '26～49 天' },
    { level: 6, label: 'Lv.6 永久', intervalMs: 55 * 24 * 60 * 60 * 1000, stabilityHours: 1440, desc: '50+ 天' }
  ];

  const HOUR_MS = 60 * 60 * 1000;
  const DAY_MS = 24 * HOUR_MS;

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
      nextReviewAt: now,
      updatedAt: now
    };
  }

  function intervalToLevel(intervalMs) {
    if (intervalMs < 12 * HOUR_MS) return 0;
    if (intervalMs < 2 * DAY_MS) return 1;
    if (intervalMs < 5 * DAY_MS) return 2;
    if (intervalMs < 12 * DAY_MS) return 3;
    if (intervalMs < 25 * DAY_MS) return 4;
    if (intervalMs < 50 * DAY_MS) return 5;
    return 6;
  }

  // Estimate Ebbinghaus memory retention R = e^(-t * 0.223 / scheduledInterval) in [1, 100]
  // At t = scheduledInterval, R ≈ 80% (optimal review point); decays smoothly afterward.
  function getRetentionPercent(item, now = Date.now()) {
    if (item.isNew || !item.lastReviewedAt) {
      return 0;
    }
    const elapsedMs = Math.max(0, now - item.lastReviewedAt);
    const scheduledMs = Math.max(
      10 * 60 * 1000,
      (item.nextReviewAt || item.lastReviewedAt) - item.lastReviewedAt
    );
    // Decay constant 0.223 => ~80% at scheduledMs, ~37% at 4.5x scheduledMs
    const retention = Math.exp((-elapsedMs * 0.22314) / scheduledMs) * 100;
    return Math.max(1, Math.min(100, Math.round(retention)));
  }

  function isDue(item, now = Date.now()) {
    if (item.isNew) return false;
    return (item.nextReviewAt || 0) <= now;
  }

  function isWeak(item) {
    return !item.isNew && (item.level === 0 || item.wrongCount > item.correctCount);
  }

  // Fine-grained SM-2 + Ebbinghaus update
  // meta.quality: 'fluent' (default) | 'hesitant' (elimination / slow / previously wrong)
  function recordAnswer(item, isCorrect, now = Date.now(), meta = {}) {
    const updated = Object.assign({}, item);
    updated.isNew = false;
    updated.lastReviewedAt = now;
    updated.updatedAt = now;

    const prevIntervalMs = item.lastReviewedAt && item.nextReviewAt
      ? Math.max(10 * 60 * 1000, item.nextReviewAt - item.lastReviewedAt)
      : 0;

    if (isCorrect) {
      updated.correctCount = (updated.correctCount || 0) + 1;
      const c = updated.correctCount;
      const w = updated.wrongCount || 0;
      // Accuracy-based ease multiplier (~0.75 to ~1.75)
      const accuracy = (c + 1) / (c + w + 2);

      if (meta && meta.quality === 'hesitant') {
        updated.streak = 0;
        const baseMs = prevIntervalMs > 0 ? prevIntervalMs * 0.45 : 2 * HOUR_MS;
        const nextIntervalMs = Math.max(30 * 60 * 1000, Math.min(2 * DAY_MS, Math.round(baseMs)));
        updated.level = intervalToLevel(nextIntervalMs);
        updated.nextReviewAt = now + nextIntervalMs;
      } else {
        updated.streak = (updated.streak || 0) + 1;
        const ease = 0.75 + accuracy * 0.7 + Math.min(0.35, updated.streak * 0.07);
        let nextIntervalMs;
        if (item.isNew || prevIntervalMs < 6 * HOUR_MS) {
          // First fluent graduation: 12h if prior errors, 20h-24h if clean
          nextIntervalMs = w > 0 ? 12 * HOUR_MS : Math.round(22 * HOUR_MS * (0.9 + accuracy * 0.2));
        } else {
          nextIntervalMs = Math.min(120 * DAY_MS, Math.round(prevIntervalMs * (1.45 + ease * 0.55)));
        }
        updated.level = intervalToLevel(nextIntervalMs);
        updated.nextReviewAt = now + nextIntervalMs;
      }
    } else {
      updated.wrongCount = (updated.wrongCount || 0) + 1;
      updated.streak = 0;
      updated.level = 0;
      // Repeated misses shorten re-test interval (10m -> 6m -> 3m)
      const mins = Math.max(2, 10 - Math.min(8, (updated.wrongCount - 1) * 2));
      updated.nextReviewAt = now + mins * 60 * 1000;
    }

    return updated;
  }

  function formatRelativeDue(item, now = Date.now()) {
    if (item.isNew) return '尚未測驗';
    const diff = (item.nextReviewAt || 0) - now;
    if (diff <= 0) {
      const overdueHours = Math.floor(Math.abs(diff) / HOUR_MS);
      if (overdueHours < 1) return '現在到期';
      if (overdueHours < 24) return `已逾期 ${overdueHours} 小時`;
      return `已逾期 ${Math.floor(overdueHours / 24)} 天`;
    }
    const mins = Math.ceil(diff / (60 * 1000));
    if (mins < 60) return `${mins} 分鐘後`;
    const hours = Math.ceil(diff / HOUR_MS);
    if (hours < 24) return `${hours} 小時後`;
    const days = Math.round((diff / DAY_MS) * 10) / 10;
    return `${days} 天後`;
  }

  function shuffleArray(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  // Select words for the next quiz round:
  // 1. Randomly pick unquizzed new words first
  // 2. Then proceed with due & remaining words ordered by the forgetting curve
  function selectQuizWords(words, count, mode = 'srs', now = Date.now()) {
    if (!words.length) return { selected: [], dueCount: 0, newCount: 0, fillerCount: 0 };

    const dueList = words
      .filter((w) => isDue(w, now))
      .sort((a, b) => getUrgencyScore(b, now) - getUrgencyScore(a, now));

    const newList = shuffleArray(words.filter((w) => w.isNew));
    const weakList = words
      .filter((w) => isWeak(w))
      .sort((a, b) => getUrgencyScore(b, now) - getUrgencyScore(a, now));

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
      selected = shuffleArray(words).slice(0, count);
      fillerCount = selected.length;
    } else {
      for (const w of newList) {
        if (selected.length >= count) break;
        selected.push(w);
        newCount++;
      }
      for (const w of dueList) {
        if (selected.length >= count) break;
        selected.push(w);
        dueCount++;
      }
      if (selected.length < count) {
        const usedIds = new Set(selected.map((w) => w.id));
        const remaining = words
          .filter((w) => !usedIds.has(w.id))
          .sort((a, b) => getUrgencyScore(b, now) - getUrgencyScore(a, now));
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
    const wrongRatio = (item.wrongCount || 0) / ((item.correctCount || 0) + 1);
    const retention = getRetentionPercent(item, now);

    if (!item.isNew && isDue(item, now)) {
      const scheduledMs = Math.max(10 * 60 * 1000, (item.nextReviewAt || now) - (item.lastReviewedAt || now));
      const overdueRatio = Math.min(10, (now - (item.nextReviewAt || now)) / scheduledMs);
      return 1200 + (100 - retention) * 4 + overdueRatio * 80 + wrongRatio * 120;
    }
    if (!item.isNew && item.level === 0) {
      return 900 + (100 - retention) * 2 + wrongRatio * 120;
    }
    if (item.isNew) {
      return 650;
    }
    const hoursUntilDue = Math.max(0, ((item.nextReviewAt || now) - now) / HOUR_MS);
    return Math.max(0, 550 - Math.min(450, hoursUntilDue * 1.5) + (100 - retention) * 2 + wrongRatio * 60);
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

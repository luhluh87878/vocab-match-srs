/* AI Prompt Generator & Multi-Format Vocabulary Parser */
(function (global) {
  'use strict';

  function generateAIPrompt({ sourceText = '', limit = 15, level = '實用核心（高中／多益）' }) {
    const trimmed = sourceText.trim();
    const sourceSection = trimmed
      ? `請從以下我提供的內容中，挑選最多 ${limit} 個「${level}」的重點英文單字或片語：\n"""\n${trimmed}\n"""`
      : `請幫我精選 ${limit} 個「${level}」的重點英文單字。`;

    return `${sourceSection}

請嚴格遵守以下輸出格式，不要加入多餘的說明、標題、編號或 Markdown 表格線，每一行只放一個單字，並使用半形直線符號「|」分隔三個欄位：

英文單字 | 詞性 | 繁體中文意思

格式規範：
1. 第一欄：英文單字或片語（使用原形，例如 abandon、take off）。
2. 第二欄：詞性縮寫（如 n.、v.、adj.、adv.、prep.、phr.，若有多詞性可用 / 連接，如 n./v.）。
3. 第三欄：簡潔準確的繁體中文意思（多個意思可用頓號分隔，最多不超過 15 個字）。

輸出範例：
resilient | adj. | 有彈性的、能迅速恢復的
allocate | v. | 分配、撥出
inevitable | adj. | 不可避免的`;
  }

  function cleanCell(str) {
    return String(str || '')
      .trim()
      .replace(/^[\d]+[.)、\s]+/, '') // remove leading list numbers like "1. "
      .replace(/^[-*•]\s+/, '')       // remove bullet points
      .replace(/^["']|["']$/g, '')    // remove surrounding quotes
      .trim();
  }

  function splitPosAndMeaning(rawRight) {
    const text = cleanCell(rawRight);
    // Match leading POS like "n.", "v.", "adj.", "adv.", "prep.", "conj.", "phr.", "n./v."
    const match = text.match(/^([a-zA-Z]{1,6}\.(?:\s*\/\s*[a-zA-Z]{1,6}\.)?)\s*(.+)$/);
    if (match) {
      return {
        pos: match[1].replace(/\s+/g, ''),
        meaning: cleanCell(match[2])
      };
    }
    return { pos: '', meaning: text };
  }

  function parseCsvLine(line) {
    const out = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        out.push(cur);
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur);
    return out;
  }

  function looksLikePos(str) {
    const s = String(str || '').trim();
    if (!s || s.length > 24) return false;
    return /^(n|v|vt|vi|adj|adv|prep|conj|pron|int|interj|art|aux|phr|num|det)\b\.?/i.test(s)
      || /^(名詞|動詞|及物動詞|不及物動詞|形容詞|副詞|介系詞|連接詞|代名詞|感嘆詞|片語)$/.test(s);
  }

  function detectHeaderMapping(cells) {
    const lower = cells.map((c) => String(c || '').trim().toLowerCase());
    const idxWord = lower.findIndex((c) => /^(英文|單字|英文單字|word|english|en|vocab|vocabulary)$/.test(c));
    const idxPos = lower.findIndex((c) => /^(詞性|pos|part of speech|part_of_speech)$/.test(c));
    const idxMeaning = lower.findIndex((c) => /^(中文|意思|中文意思|釋義|翻譯|meaning|chinese|zh|definition|def)$/.test(c));
    if (idxWord !== -1 && idxMeaning !== -1) {
      return { idxWord, idxPos, idxMeaning };
    }
    return null;
  }

  function parseVocabularyInput(rawText) {
    const text = String(rawText || '').replace(/^\uFEFF/, '').trim();
    if (!text) return [];

    // Try JSON array first
    if (text.startsWith('[') || text.startsWith('{')) {
      try {
        const parsed = JSON.parse(text);
        const arr = Array.isArray(parsed) ? parsed : (parsed.words || []);
        const valid = arr
          .map((item) => ({
            word: cleanCell(item.word || item.english || item.en || ''),
            pos: cleanCell(item.pos || item.partOfSpeech || ''),
            meaning: cleanCell(item.meaning || item.chinese || item.zh || '')
          }))
          .filter((item) => item.word && item.meaning);
        if (valid.length > 0) return valid;
      } catch (_) {
        // Fallback to line-based parsing
      }
    }

    const lines = text.split(/\r?\n/);
    const results = [];
    let headerMap = null;

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      // Skip markdown table dividers
      if (/^\|?[\s:-]+\|/.test(line) && !/[a-zA-Z]/.test(line)) continue;

      let parts = [];
      if (line.includes('|')) {
        parts = line.replace(/^\|+|\|+$/g, '').split('|').map(cleanCell);
      } else if (line.includes('\t')) {
        parts = line.split('\t').map(cleanCell);
      } else if (line.includes(',')) {
        parts = parseCsvLine(line).map(cleanCell);
      } else {
        // Try "word - pos meaning" or "word : pos meaning"
        const dashMatch = line.match(/^([a-zA-Z][a-zA-Z\s'-]{0,40}?)\s*[-–—:：]\s*(.+)$/);
        if (dashMatch) {
          parts = [cleanCell(dashMatch[1]), cleanCell(dashMatch[2])];
        }
      }

      // Check header row once
      if (!results.length && !headerMap && parts.length >= 2) {
        const detected = detectHeaderMapping(parts);
        if (detected) {
          headerMap = detected;
          continue;
        }
        if (/^(英文|單字|word|english)$/i.test(parts[0])) continue;
      }

      if (headerMap && parts.length >= 2) {
        const word = parts[headerMap.idxWord] || '';
        const pos = headerMap.idxPos !== -1 ? (parts[headerMap.idxPos] || '') : '';
        const meaning = parts[headerMap.idxMeaning] || '';
        if (word && meaning) {
          results.push({ word, pos, meaning });
          continue;
        }
      }

      // If first column is just a row index number (e.g. Google Sheets row #) and there are 4+ columns
      if (parts.length >= 4 && /^\d+$/.test(parts[0])) {
        parts = parts.slice(1);
      }

      if (parts.length >= 3) {
        const word = parts[0];
        let pos = parts[1];
        let meaning = parts.slice(2).join('、');

        // Auto-detect "英文 | 中文 | 詞性" order
        if (!looksLikePos(parts[1]) && looksLikePos(parts[2])) {
          meaning = parts[1];
          pos = parts[2];
        }

        if (word && meaning) {
          results.push({ word, pos, meaning });
        }
      } else if (parts.length === 2) {
        const word = parts[0];
        const { pos, meaning } = splitPosAndMeaning(parts[1]);
        if (word && meaning) {
          results.push({ word, pos, meaning });
        }
      }
    }

    return results;
  }

  global.VocabParser = {
    generateAIPrompt,
    parseVocabularyInput
  };
})(window);

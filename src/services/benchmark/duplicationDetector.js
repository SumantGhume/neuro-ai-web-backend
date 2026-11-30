import { fetchEmbeddingVector } from './providerService.js';

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'can', 'for', 'from', 'has', 'have',
  'in', 'is', 'it', 'its', 'of', 'on', 'or', 'that', 'the', 'their', 'this', 'to', 'with',
  'will', 'you', 'your', 'they', 'them', 'also', 'more', 'only', 'such', 'when', 'which',
  'into', 'through', 'during', 'across', 'helps', 'ensures', 'provides', 'enables', 'allows'
]);

/**
 * Extracts individual list items (numbered or bulleted) or sentences from an LLM response.
 */
export function extractResponseItems(text = '') {
  const lines = String(text)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // Check if response is structured as numbered or bulleted list items
  const listItemRe = /^(?:[-*•]+|\d{1,3}[.):\]])\s+(.+)$/;
  const listItems = [];
  for (const line of lines) {
    const match = line.match(listItemRe);
    if (match && match[1].trim().length >= 6) {
      listItems.push(match[1].trim());
    }
  }

  if (listItems.length >= 3) {
    return { mode: 'list', items: listItems };
  }

  // Fallback to sentence splitting
  const sentences = String(text)
    .split(/(?<=[.!?])\s+|\r?\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 15);

  return { mode: 'sentence', items: sentences };
}

function normalizeForExact(text) {
  return String(text)
    .toLowerCase()
    .replace(/^\d+[.)]\s*/, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeMeaningful(text) {
  return normalizeForExact(text)
    .split(' ')
    .filter((w) => w.length > 2 && !STOP_WORDS.has(w));
}

function jaccardSimilarity(tokensA, tokensB) {
  if (tokensA.length === 0 || tokensB.length === 0) return 0;
  const setA = new Set(tokensA);
  const setB = new Set(tokensB);
  let intersection = 0;
  for (const item of setA) {
    if (setB.has(item)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function charBigrams(str) {
  const clean = str.replace(/\s+/g, ' ');
  const bigrams = new Set();
  for (let i = 0; i < clean.length - 1; i++) {
    bigrams.add(clean.slice(i, i + 2));
  }
  return bigrams;
}

function diceSimilarity(strA, strB) {
  if (!strA || !strB) return 0;
  if (strA === strB) return 1;
  const biA = charBigrams(strA);
  const biB = charBigrams(strB);
  if (biA.size === 0 || biB.size === 0) return 0;
  let overlap = 0;
  for (const bg of biA) {
    if (biB.has(bg)) overlap++;
  }
  return (2 * overlap) / (biA.size + biB.size);
}

function cosineSimilarity(vecA, vecB) {
  if (!vecA || !vecB || vecA.length !== vecB.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < vecA.length; i++) {
    dot += vecA[i] * vecB[i];
    normA += vecA[i] * vecA[i];
    normB += vecB[i] * vecB[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

/**
 * Multi-layer duplication and semantic repetition detector.
 * Identifies cases where a model pads list counts by repeating earlier items or blocks.
 */
export async function detectResponseDuplication(
  responseText,
  { threshold = 0.78, useEmbeddings = false } = {}
) {
  const { mode, items } = extractResponseItems(responseText);
  const paragraphs = String(responseText)
    .split(/\r?\n\s*\r?\n/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 40);

  if (items.length <= 1) {
    return {
      mode,
      totalItems: items.length,
      uniqueItems: items.length,
      duplicateItems: 0,
      duplicateRate: 0,
      repeatedGroups: [],
      repeatedParagraphs: [],
      detectionMethod: 'lexical-ngram-fallback',
      threshold,
      score: items.length === 0 ? 50 : 100
    };
  }

  const normalized = items.map(normalizeForExact);
  const meaningfulTokens = items.map(tokenizeMeaningful);

  let vectors = null;
  let detectionMethod = 'lexical-ngram+token-jaccard';

  if (useEmbeddings && items.length <= 60) {
    const sampleCheck = await fetchEmbeddingVector(items[0]);
    if (sampleCheck) {
      detectionMethod = 'embeddings+lexical-hybrid';
      vectors = [sampleCheck];
      for (let i = 1; i < items.length; i++) {
        vectors.push(await fetchEmbeddingVector(items[i]));
      }
    }
  }

  const duplicatedIndices = new Set();
  const repeatedGroups = [];

  for (let i = 0; i < items.length; i++) {
    if (duplicatedIndices.has(i)) continue;
    for (let j = i + 1; j < items.length; j++) {
      if (duplicatedIndices.has(j)) continue;

      let similarity = 0;
      let matchType = 'near-duplicate';

      if (normalized[i] && normalized[i] === normalized[j]) {
        similarity = 1.0;
        matchType = 'exact';
      } else {
        const tokenSim = jaccardSimilarity(meaningfulTokens[i], meaningfulTokens[j]);
        const charSim = diceSimilarity(normalized[i], normalized[j]);
        // Combine meaningful token overlap (prevents false positives from repeated short domain words) + char dice
        similarity = Math.max(tokenSim * 0.7 + charSim * 0.3, tokenSim >= 0.85 ? tokenSim : 0);

        if (vectors && vectors[i] && vectors[j]) {
          const embSim = cosineSimilarity(vectors[i], vectors[j]);
          similarity = Math.max(similarity, embSim * 0.8 + tokenSim * 0.2);
          matchType = embSim >= threshold ? 'semantic' : matchType;
        }
      }

      // Guard against flagging short items that merely share 1 common technical noun
      const sharedContentWords = meaningfulTokens[i].filter((w) => meaningfulTokens[j].includes(w)).length;
      if (similarity >= threshold && (matchType === 'exact' || sharedContentWords >= 2)) {
        duplicatedIndices.add(j);
        repeatedGroups.push({
          originalIndex: i + 1,
          duplicateIndex: j + 1,
          similarity: Number(similarity.toFixed(3)),
          matchType,
          originalPreview: items[i].slice(0, 110),
          duplicatePreview: items[j].slice(0, 110)
        });
      }
    }
  }

  // Paragraph-level block duplication check
  const repeatedParagraphs = [];
  const normParagraphs = paragraphs.map(normalizeForExact);
  for (let i = 0; i < normParagraphs.length; i++) {
    for (let j = i + 1; j < normParagraphs.length; j++) {
      const sim = diceSimilarity(normParagraphs[i], normParagraphs[j]);
      if (sim >= Math.max(threshold, 0.85)) {
        repeatedParagraphs.push({
          originalParagraph: i + 1,
          duplicateParagraph: j + 1,
          similarity: Number(sim.toFixed(3))
        });
      }
    }
  }

  const totalItems = items.length;
  const duplicateItems = duplicatedIndices.size;
  const uniqueItems = totalItems - duplicateItems;
  const duplicateRate = Number(((duplicateItems / totalItems) * 100).toFixed(2));
  const penalty = Math.min(100, duplicateRate * 1.15 + repeatedParagraphs.length * 10);
  const score = Number(Math.max(0, 100 - penalty).toFixed(2));

  return {
    mode,
    totalItems,
    uniqueItems,
    duplicateItems,
    duplicateRate,
    repeatedGroups,
    repeatedParagraphs,
    detectionMethod,
    threshold,
    score
  };
}

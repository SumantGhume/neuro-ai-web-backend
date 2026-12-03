import { fetchEmbeddingVector } from './providerService.js';

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'can', 'for', 'from', 'has', 'have',
  'in', 'is', 'it', 'its', 'of', 'on', 'or', 'that', 'the', 'their', 'this', 'to', 'with',
  'will', 'you', 'your', 'they', 'them', 'also', 'more', 'only', 'such', 'when', 'which',
  'into', 'through', 'during', 'across', 'helps', 'ensures', 'provides', 'enables', 'allows',
  // Generic list-opener adjectives/verbs that disguise paraphrased duplicates
  'improved', 'improves', 'enhanced', 'enhances', 'better', 'increased', 'increases',
  'reduced', 'reduces', 'simplified', 'simplifies', 'easier', 'faster', 'lower', 'greater',
  'higher', 'effective', 'efficient', 'optimized', 'optimizes', 'streamlined', 'various',
  'multiple', 'different', 'single', 'overall', 'due', 'based', 'among', 'within', 'using',
  'via', 'associated', 'tailored', 'providing', 'ensuring', 'achieving', 'achieved'
]);

const CONCEPT_STEMS = {
  scalability: 'scalability',
  scalable: 'scalability',
  scaling: 'scalability',
  scale: 'scalability',
  resource: 'resource_utilization',
  resources: 'resource_utilization',
  allocation: 'resource_utilization',
  utilization: 'resource_utilization',
  computing: 'resource_utilization',
  computational: 'resource_utilization',
  cost: 'cost_savings',
  costs: 'cost_savings',
  savings: 'cost_savings',
  saving: 'cost_savings',
  expensive: 'cost_savings',
  security: 'security_threat',
  threats: 'security_threat',
  threat: 'security_threat',
  malicious: 'security_threat',
  attack: 'security_threat',
  attacks: 'security_threat',
  ddos: 'security_threat',
  denial: 'security_threat',
  mitigation: 'security_threat',
  protection: 'security_threat',
  monitoring: 'observability',
  logs: 'observability',
  logging: 'observability',
  analytics: 'observability',
  metrics: 'observability',
  reporting: 'observability',
  auditing: 'observability',
  compliance: 'compliance_policy',
  policy: 'compliance_policy',
  policies: 'compliance_policy',
  enforcement: 'compliance_policy',
  latency: 'performance_speed',
  performance: 'performance_speed',
  degradation: 'performance_speed',
  peak: 'performance_speed',
  experience: 'performance_speed',
  management: 'admin_management',
  maintenance: 'admin_management',
  administration: 'admin_management',
  overhead: 'admin_management',
  centralized: 'admin_management',
  processes: 'admin_management',
  flexibility: 'flexibility',
  custom: 'flexibility',
  availability: 'resilience_uptime',
  resilience: 'resilience_uptime',
  overloading: 'resilience_uptime',
  spikes: 'resilience_uptime',
  bursts: 'resilience_uptime'
};

// Specific technical discriminators indicate an item teaches a concrete distinct mechanism
const TECHNICAL_MECHANISM_TOKENS = new Set([
  'rpm', 'tpm', 'redis', 'p99', 'gpu', 'vram', 'cpu', 'credit', 'credits', 'quota', 'quotas',
  'billing', '429', 'retry', 'webhook', 'webhooks', 'scraper', 'scrapers', 'failover', 'cold',
  'sandbox', 'concurrency', 'concurrent', 'queue', 'queues', 'backpressure', 'sla', 'slas',
  'token', 'tokens', 'bandwidth', 'postgresql', 'socket', 'oauth', 'jwt', 'rbac', 'burst'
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

function extractConceptProfile(tokens, subjectTokensSet) {
  const concepts = new Set();
  const specificTokens = [];
  const techTokens = new Set();

  for (const t of tokens) {
    if (subjectTokensSet.has(t)) continue;
    specificTokens.push(t);
    if (CONCEPT_STEMS[t]) concepts.add(CONCEPT_STEMS[t]);
    if (TECHNICAL_MECHANISM_TOKENS.has(t)) techTokens.add(t);
  }
  return { concepts: [...concepts], specificTokens, techTokens };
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
 * Multi-layer duplication and conceptual semantic-overlap detector.
 * Identifies verbatim repeats, near-duplicates, AND paraphrased conceptual padding.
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
      exactDuplicates: 0,
      nearDuplicates: 0,
      semanticOverlaps: 0,
      distinctConceptEstimate: items.length,
      duplicateRate: 0,
      status: items.length === 0 ? 'WARN' : 'PASS',
      repeatedGroups: [],
      semanticOverlapGroups: [],
      conceptClusters: [],
      repeatedParagraphs: [],
      detectionMethod: 'lexical-ngram-fallback',
      threshold,
      score: items.length === 0 ? 50 : 100
    };
  }

  const normalized = items.map(normalizeForExact);
  const meaningfulTokens = items.map(tokenizeMeaningful);

  // Identify ubiquitous subject tokens (appearing in >40% of items when items >= 6)
  // so repeated prompt nouns ("multi", "tenant", "rate", "limiting", "clients") don't inflate overlap scores.
  const termDocFreq = new Map();
  for (const toks of meaningfulTokens) {
    for (const uniq of new Set(toks)) {
      termDocFreq.set(uniq, (termDocFreq.get(uniq) || 0) + 1);
    }
  }
  const subjectTokensSet = new Set();
  if (items.length >= 6) {
    for (const [term, df] of termDocFreq.entries()) {
      if (df / items.length >= 0.4 && !CONCEPT_STEMS[term]) {
        subjectTokensSet.add(term);
      }
    }
  }

  const conceptProfiles = meaningfulTokens.map((toks) => extractConceptProfile(toks, subjectTokensSet));

  let vectors = null;
  let detectionMethod = 'lexical-ngram+concept-clustering';

  if (useEmbeddings && items.length <= 60) {
    const sampleCheck = await fetchEmbeddingVector(items[0]);
    if (sampleCheck) {
      detectionMethod = 'embeddings+concept-hybrid';
      vectors = [sampleCheck];
      for (let i = 1; i < items.length; i++) {
        vectors.push(await fetchEmbeddingVector(items[i]));
      }
    }
  }

  const duplicatedIndices = new Set();
  const semanticOverlapIndices = new Set();
  const repeatedGroups = [];
  const semanticOverlapGroups = [];
  let exactDuplicates = 0;
  let nearDuplicates = 0;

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
        const specSim = jaccardSimilarity(conceptProfiles[i].specificTokens, conceptProfiles[j].specificTokens);
        const charSim = diceSimilarity(normalized[i], normalized[j]);
        similarity = Math.max(tokenSim * 0.7 + charSim * 0.3, specSim * 0.75 + charSim * 0.25, tokenSim >= 0.85 ? tokenSim : 0);

        if (vectors && vectors[i] && vectors[j]) {
          const embSim = cosineSimilarity(vectors[i], vectors[j]);
          similarity = Math.max(similarity, embSim * 0.8 + tokenSim * 0.2);
          matchType = embSim >= threshold ? 'semantic' : matchType;
        }
      }

      const sharedContentWords = meaningfulTokens[i].filter((w) => meaningfulTokens[j].includes(w)).length;

      // 1. High-confidence exact / near duplicate check
      if (similarity >= threshold && (matchType === 'exact' || sharedContentWords >= 2)) {
        duplicatedIndices.add(j);
        if (matchType === 'exact') exactDuplicates++;
        else nearDuplicates++;
        repeatedGroups.push({
          originalIndex: i + 1,
          duplicateIndex: j + 1,
          similarity: Number(similarity.toFixed(3)),
          matchType,
          originalPreview: items[i].slice(0, 110),
          duplicatePreview: items[j].slice(0, 110)
        });
        continue;
      }

      // 2. Conceptual / paraphrased overlap check (moderate lexical or shared generic concept stem without distinct tech mechanism)
      if (!semanticOverlapIndices.has(j)) {
        const profA = conceptProfiles[i];
        const profB = conceptProfiles[j];
        const sharedConcepts = profA.concepts.filter((c) => profB.concepts.includes(c));
        const hasDifferentTechMechanisms =
          profB.techTokens.size > 0 &&
          [...profB.techTokens].some((t) => !profA.techTokens.has(t));

        const specOverlap = profA.specificTokens.filter((w) => profB.specificTokens.includes(w) && !CONCEPT_STEMS[w]).length;
        const conceptualMatch =
          !hasDifferentTechMechanisms &&
          ((similarity >= 0.36 && sharedConcepts.length >= 1) ||
            (sharedConcepts.length >= 1 && (sharedConcepts.length >= 2 || specOverlap >= 1 || similarity >= 0.25)));

        if (conceptualMatch) {
          semanticOverlapIndices.add(j);
          semanticOverlapGroups.push({
            originalIndex: i + 1,
            overlapIndex: j + 1,
            conceptCluster: sharedConcepts[0] || 'paraphrase',
            similarity: Number(similarity.toFixed(3)),
            originalPreview: items[i].slice(0, 100),
            overlapPreview: items[j].slice(0, 100)
          });
        }
      }
    }
  }

  // Concept cluster summary map
  const clusterMap = new Map();
  for (let idx = 0; idx < items.length; idx++) {
    for (const c of conceptProfiles[idx].concepts) {
      if (!clusterMap.has(c)) clusterMap.set(c, []);
      clusterMap.get(c).push(idx + 1);
    }
  }
  const conceptClusters = Array.from(clusterMap.entries())
    .filter(([, indices]) => indices.length >= 2)
    .map(([concept, indices]) => ({ concept, count: indices.length, items: indices }))
    .sort((a, b) => b.count - a.count);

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
  const semanticOverlaps = semanticOverlapIndices.size;
  const uniqueItems = totalItems - duplicateItems;
  const distinctConceptEstimate = Math.max(1, totalItems - duplicateItems - semanticOverlaps);
  const duplicateRate = Number(((duplicateItems / totalItems) * 100).toFixed(2));
  const semanticOverlapRate = Number(((semanticOverlaps / totalItems) * 100).toFixed(2));

  // Score penalizes exact/near duplicates strongly, and paraphrased conceptual overlaps moderately
  const penalty = Math.min(
    100,
    duplicateRate * 1.15 + semanticOverlapRate * 0.65 + repeatedParagraphs.length * 10
  );
  const score = Number(Math.max(0, 100 - penalty).toFixed(2));

  let status = 'PASS';
  if (duplicateRate > 15 || score < 45) status = 'FAIL';
  else if (duplicateItems > 0 || semanticOverlaps >= 3 || score < 85) status = 'WARN';

  return {
    mode,
    totalItems,
    uniqueItems,
    duplicateItems,
    exactDuplicates,
    nearDuplicates,
    semanticOverlaps,
    semanticOverlapRate,
    distinctConceptEstimate,
    duplicateRate,
    status,
    repeatedGroups,
    semanticOverlapGroups: semanticOverlapGroups.slice(0, 30),
    conceptClusters,
    repeatedParagraphs,
    detectionMethod,
    threshold,
    score
  };
}

import http from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PARAMS } from '../core/params.js';

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 39147;
const MAX_BODY_BYTES = 512 * 1024;
const EXTENSION_ORIGIN = /^chrome-extension:\/\/[a-p]{32}$/;

function formatTime(value) {
  const date = new Date(Number(value) || value || Date.now());
  return Number.isNaN(date.getTime()) ? 'unknown time' : date.toLocaleTimeString();
}

function formatDate(value) {
  if (!value) return 'none';
  const date = new Date(Number(value));
  return Number.isNaN(date.getTime()) ? 'invalid date' : date.toLocaleString();
}

function formatNumber(value, digits = 3) {
  if (value === null || value === undefined || value === '') return 'n/a';
  return Number.isFinite(Number(value)) ? Number(value).toFixed(digits) : 'n/a';
}

function formatCredit(value) {
  return formatNumber(value, 4);
}

function formatCardLabel(card) {
  const front = String(card.front || '').replace(/\s+/g, ' ').trim();
  return `${card.cardId || 'unknown card'}${front ? ` "${front}"` : ''}`;
}

function json(value) {
  return JSON.stringify(value);
}

function formatSeconds(milliseconds) {
  return `${formatNumber((Number(milliseconds) || 0) / 1000, 1)}s`;
}

function describeReviewStep(step) {
  const inputs = step.inputs || {};
  const result = step.result;
  switch (step.id) {
    case 'ease-factor-update': {
      const difference = 5 - inputs.grade;
      const adjustment = 0.1 - difference * (0.08 + difference * 0.02);
      return `Ease factor: ${formatNumber(inputs.easeBefore, 2)} ${adjustment < 0 ? '-' : '+'} ${formatNumber(Math.abs(adjustment), 3)} from quality ${inputs.grade}; floor is 1.30. Result ${formatNumber(result, 2)}.`;
    }

    case 'repetitions-base-interval': {
      if (inputs.grade < 3) {
        return `Again/failed recall: repetitions ${inputs.repetitionsBefore} -> 0; base interval resets to 1 day.`;
      }
      if (result.repetitions === 1) return 'First successful repetition: base interval is 1 day.';
      if (result.repetitions === 2) return 'Second successful repetition: base interval is 6 days.';
      return `Later successful repetition: round(${formatNumber(inputs.baseBefore, 2)}d x ease ${formatNumber(inputs.easeFactor, 2)}) = ${result.baseInterval}d.`;
    }

    case 'credit-clamp':
      return inputs.grade >= 3
        ? `Successful recall: use min(${formatCredit(inputs.exposureCredit)}, ${formatCredit(inputs.creditCap)}) = ${formatCredit(result)} exposure credit.`
        : `Quality ${inputs.grade} is below 3: exposure multiplier receives 0 credit; stored credit is cleared by this review.`;

    case 'exposure-multiplier': {
      const rawMultiplier = inputs.twoSided
        ? 1 + inputs.gamma * (inputs.credit - inputs.e0)
        : 1 + inputs.gamma * inputs.credit;
      const minimum = inputs.twoSided ? inputs.minMult : 1;
      const multiplierType = inputs.twoSided ? 'two-sided' : 'one-sided';
      return `Exposure multiplier (${multiplierType}): clamp(${formatNumber(rawMultiplier, 3)}, ${formatNumber(minimum, 2)}, ${formatNumber(inputs.maxMult, 2)}) = ${formatNumber(result, 3)}.`;
    }

    case 'interval-before-cap':
      return `Before deadline: max(1 day, ${formatNumber(inputs.baseInterval, 2)}d x ${formatNumber(inputs.exposureMultiplier, 3)}) = ${formatNumber(result, 2)}d.`;

    case 'deadline-cap': {
      const examDate = Number(inputs.examDate) || 0;
      const now = Number(inputs.now) || 0;
      if (!examDate || examDate <= now || result == null) {
        return 'Deadline cap: none (no future exam date).';
      }
      const daysUntilExam = (examDate - now) / 86400000;
      return `Deadline cap: (${formatNumber(daysUntilExam, 2)} days until exam / ${inputs.kReviews} planned reviews) = ${formatNumber(result, 2)} days maximum.`;
    }

    case 'final-interval':
      return inputs.deadlineCap == null
        ? `Final interval: ${formatNumber(result, 2)}d (no deadline cap).`
        : `Final interval: min(${formatNumber(inputs.intervalBeforeCap, 2)}d, ${formatNumber(inputs.deadlineCap, 2)}d cap) = ${formatNumber(result, 2)}d.`;

    default:
      return `${step.label}: ${step.formula}; inputs ${json(inputs)} -> result ${json(result)}.`;
  }
}

export function formatAlgorithmGuide(params = PARAMS) {
  return [
    '',
    '======================================================================',
    'TABDUNGEON LIVE TRACE - ALGORITHM GUIDE',
    '======================================================================',
    'TF-IDF RELEVANCE',
    '  1. Each card is a document; deck description/keywords can add one document.',
    '  2. IDF = ln((N + 1) / (document frequency + 1)) + 1.',
    '  3. L2-normalize each card TF-IDF vector, average them, then normalize the deck vector.',
    '  4. Tokenize page title (counted twice), description, keywords, and headings.',
    '  5. Page weights use token count x the deck IDF. Cosine = dot / (page norm x deck norm).',
    '  6. Out-of-vocabulary words do not match, but add to page norm to reduce the score.',
    `  At least ${params.MIN_PAGE_TOKENS} kept page tokens are required; related >= ${params.T_HI}, unrelated <= ${params.T_LO}; otherwise uncertain.`,
    '',
    'DWELL AND EXPOSURE CREDIT',
    '  Only the active, focused page is timed. Each flush caps long gaps; the exact cap is shown in DWELL events.',
    `  Scoring requires a dwell increment of at least ${params.MIN_DWELL}s.`,
    `  Credit increment = max(0, ${params.LAMBDA} x relevance score x capped new dwell / ${params.T_FULL}s).`,
    `  Per page/deck/day, awardable dwell stops at ${params.T_FULL}s; each card's credit is capped at ${params.CREDIT_CAP}.`,
    '  Credit is held on cards until a review; quality >= 3 uses it. Quality < 3 gets no multiplier credit and currently clears stored credit.',
    '',
    'SM-2 REVIEW SCHEDULE',
    '  Quality < 3 resets repetitions and the base interval to 1 day.',
    '  Successful reviews: repetition 1 -> 1 day; repetition 2 -> 6 days; later -> round(previous base interval x ease).',
    `  Default one-sided exposure multiplier = clamp(1 + ${params.GAMMA} x credit, 1, ${params.MAX_MULT}).`,
    `  A future exam date caps interval at (days until exam / ${params.K_REVIEWS} planned reviews), with a 1-day minimum.`,
    '  Final interval = min(interval before cap, deadline cap); next due = review time + final interval.',
    '',
    'Event lines below show the real inputs and outputs from the extension. These are implementation traces, not claims of validated learning benefit.',
    '======================================================================',
    ''
  ].join('\n');
}

export function formatTraceEvent(event) {
  const prefix = `[${formatTime(event.timestamp)}]`;
  const lines = [];

  switch (event.type) {
    case 'state-snapshot':
      lines.push(`${prefix} STATE SNAPSHOT - ${event.decks?.length || 0} deck(s)`);
      lines.push('  Stored data only: this is the current per-card schedule, not a recalculation.');
      for (const deck of event.decks || []) {
        lines.push(`  DECK ${deck.name} | ${deck.archived ? 'archived' : 'active'} | exam ${formatDate(deck.examDate)}`);
        for (const card of deck.cards || []) {
          lines.push(`    ${formatCardLabel(card)} | base ${formatNumber(card.baseInterval, 2)}d -> saved interval ${formatNumber(card.interval, 2)}d | exposure ${formatCredit(card.exposureCredit)} | due ${formatDate(card.dueAt)}${card.due ? ' (DUE)' : ''}`);
        }
      }
      break;

    case 'page-active':
      lines.push(`${prefix} PAGE ACTIVE - ${event.pageTitle || 'Untitled'} - ${event.host || 'unknown host'}`);
      lines.push('  The active, focused page timer starts. Relevance is scored after an eligible dwell flush.');
      break;

    case 'dwell-progress':
      lines.push(`${prefix} DWELL - ${event.pageTitle || 'Untitled'} - +${formatNumber(event.elapsedMs / 1000, 1)}s; visit total ${formatNumber(event.totalDwellMs / 1000, 1)}s`);
      lines.push(`  Algorithm: active time is measured since the prior flush, clamped to ${formatSeconds(event.maxElapsedMs)}. This increment must reach ${formatSeconds(event.minimumDwellMs)}.`);
      lines.push(`  Result: ${event.thresholdReached ? 'dwell threshold reached; relevance scoring runs for this flush' : 'below threshold; no relevance score or credit is added for this flush'}.`);
      break;

    case 'page-relevance':
      lines.push(`${prefix} TF-IDF - ${event.deckName} - score ${formatNumber(event.score)} - ${String(event.label || 'uncertain').toUpperCase()}`);
      lines.push(`  Algorithm: tokenize title x${event.titleWeight || 2}, description, keywords, headings; multiply page term counts by deck IDF; compare page/deck vectors with cosine similarity.`);
      lines.push(`  Token check: ${event.pageTokenCount ?? 'n/a'} kept / ${event.minimumPageTokens ?? 'n/a'} required | deck vocabulary ${event.deckVocabularySize ?? 'n/a'} terms.`);
      lines.push(`  Score: dot ${formatNumber(event.dot)} / (page norm ${formatNumber(event.pageNorm)} x deck norm ${formatNumber(event.deckNorm)}) = ${formatNumber(event.score)}.`);
      lines.push(`  Decision: related >= ${formatNumber(event.thresholds?.T_HI)}; unrelated <= ${formatNumber(event.thresholds?.T_LO)}; between cutoffs is uncertain.`);
      lines.push(`  Matched terms: ${(event.matchedTerms || []).join(', ') || 'none'} | outside-vocabulary terms (not matched, but included in page norm): ${(event.offTopicTerms || []).join(', ') || 'none'}`);
      if (event.tokens?.length) {
        const kept = event.tokens.filter(token => token.kept).map(token => token.stemmed);
        const dropped = event.tokens.filter(token => !token.kept).map(token => `${token.raw} (${token.reason})`);
        lines.push(`  Tokens kept: ${kept.join(', ') || 'none'}`);
        if (dropped.length) lines.push(`  Tokens dropped: ${dropped.slice(0, 12).join(', ')}${dropped.length > 12 ? ', ...' : ''}`);
      }
      if (event.termWeights?.length) {
        lines.push('  Page TF-IDF term contributions:');
        for (const term of event.termWeights) {
          lines.push(`    ${term.term}: tf=${term.pageTf}, idf=${formatNumber(term.idf)}, page weight=${formatNumber(term.pageWeight)}, deck weight=${formatNumber(term.deckWeight)}, dot contribution=${formatNumber(term.contribution)}`);
        }
      }
      break;

    case 'exposure-credit':
      lines.push(`${prefix} EXPOSURE - ${event.deckName} - visit credit +${formatCredit(event.creditIncrement)} - score ${formatNumber(event.score)} - visit dwell ${formatNumber(event.visitDwellMs / 1000, 1)}s`);
      lines.push(`  Algorithm: ${event.creditFormula || 'LAMBDA x score x eligible dwell increment / T_FULL'}`);
      if (event.formulaInputs) {
        const inputs = event.formulaInputs;
        const awardableSeconds = Math.max(
          0,
          Math.min(inputs.totalVisitDwellMs, inputs.fullDwellMs) -
          Math.min(inputs.previousVisitDwellMs, inputs.fullDwellMs)
        ) / 1000;
        lines.push(`  Calculation: ${formatNumber(inputs.lambda, 2)} x ${formatNumber(inputs.score, 3)} x ${formatNumber(awardableSeconds, 1)}s / ${formatSeconds(inputs.fullDwellMs)} = ${formatCredit(event.creditIncrement)}.`);
        lines.push(`  Visit dwell: ${formatSeconds(inputs.previousVisitDwellMs)} before -> ${formatSeconds(inputs.totalVisitDwellMs)} now; only the first ${formatSeconds(inputs.fullDwellMs)} per page/deck/day can earn credit.`);
        lines.push(`  Dwell minimum: ${formatSeconds(inputs.minimumDwellMs)}. Each card is then clamped at ${formatCredit(event.cards?.[0]?.cap)} credit.`);
      }
      for (const card of event.cards || []) {
        lines.push(`  ${formatCardLabel(card)} | ${formatCredit(card.creditBefore)} -> ${formatCredit(card.creditAfter)} / ${formatCredit(card.cap)} (+${formatCredit(card.creditAdded)})`);
      }
      lines.push('  Meaning: this updates stored card credit only. It does not change a review interval until that card is reviewed.');
      break;

    case 'review-scheduled':
      lines.push(`${prefix} SM-2 REVIEW - ${event.deckName} - ${formatCardLabel(event.card || {})} - quality ${event.quality}`);
      lines.push(`  Base interval: ${formatNumber(event.before?.baseInterval, 2)}d -> ${formatNumber(event.after?.baseInterval, 2)}d`);
      lines.push(`  Final interval: ${formatNumber(event.before?.interval, 2)}d -> ${formatNumber(event.after?.interval, 2)}d | due ${formatDate(event.before?.dueAt)} -> ${formatDate(event.after?.dueAt)}`);
      const deadlineCap = event.after?.schedule?.deadlineCap;
      lines.push(`  Exposure used: ${formatCredit(event.exposureCredit)} | deadline cap: ${deadlineCap == null ? 'none' : `${formatNumber(deadlineCap, 2)}d`}`);
      lines.push('  Algorithm steps (actual values):');
      (event.steps || []).forEach((step, index) => {
        lines.push(`    ${index + 1}. ${describeReviewStep(step)}`);
      });
      break;

    case 'practice-test-rated':
      lines.push(`${prefix} PRACTICE TEST - SM-2 PREVIEW - ${event.deckName} - ${formatCardLabel(event.card || {})} - rating ${event.quality}`);
      lines.push('  Simulation only: the calculation below is hypothetical; the card schedule, exposure credit, and review history were not changed.');
      lines.push(`  Base interval: ${formatNumber(event.before?.baseInterval, 2)}d -> ${formatNumber(event.after?.baseInterval, 2)}d`);
      lines.push(`  Final interval: ${formatNumber(event.before?.interval, 2)}d -> ${formatNumber(event.after?.interval, 2)}d | due ${formatDate(event.before?.dueAt)} -> ${formatDate(event.after?.dueAt)}`);
      const practiceDeadlineCap = event.after?.schedule?.deadlineCap;
      lines.push(`  Exposure used: ${formatCredit(event.exposureCredit)} | deadline cap: ${practiceDeadlineCap == null ? 'none' : `${formatNumber(practiceDeadlineCap, 2)}d`}`);
      lines.push('  Algorithm steps (hypothetical values):');
      (event.steps || []).forEach((step, index) => {
        lines.push(`    ${index + 1}. ${describeReviewStep(step)}`);
      });
      break;

    case 'deck-created':
      lines.push(`${prefix} DECK CREATED - ${event.name} - exam ${formatDate(event.examDate)} - ${event.cardCount || 0} card(s)`);
      break;

    case 'deck-updated':
      lines.push(`${prefix} DECK UPDATED - ${event.name} - exam ${formatDate(event.after?.examDate)} - ${event.cardCount || 0} card(s)`);
      lines.push(`  Exam date ${formatDate(event.before?.examDate)} -> ${formatDate(event.after?.examDate)}. Existing schedules are unchanged; the scheduler calculates a deadline cap during each review.`);
      break;

    case 'deck-archived':
    case 'deck-restored':
    case 'deck-deleted':
      lines.push(`${prefix} ${event.type.replace('deck-', 'DECK ').toUpperCase()} - ${event.name}`);
      break;

    case 'card-added':
    case 'card-updated':
    case 'card-deleted':
      lines.push(`${prefix} ${event.type.replace('card-', 'CARD ').toUpperCase()} - ${formatCardLabel(event.card || {})} - deck ${event.deckName}`);
      break;

    case 'due-dates-reset':
      lines.push(`${prefix} SCHEDULE RESET - ${event.deckName} - ${event.cards?.length || 0} card(s) set to due now`);
      for (const card of event.cards || []) {
        lines.push(`  ${formatCardLabel(card)} | previous due ${formatDate(card.previousDueAt)} -> due now`);
      }
      break;

    default:
      lines.push(`${prefix} ${String(event.type || 'TRACE EVENT').toUpperCase()} - ${json(event)}`);
  }

  return `${lines.join('\n')}\n\n`;
}

export function createLiveTraceServer({
  host = DEFAULT_HOST,
  port = DEFAULT_PORT,
  write = text => process.stdout.write(text)
} = {}) {
  const server = http.createServer((request, response) => {
    const origin = request.headers.origin;
    const allowedOrigin = typeof origin === 'string' && EXTENSION_ORIGIN.test(origin);
    if (allowedOrigin) {
      response.setHeader('Access-Control-Allow-Origin', origin);
      response.setHeader('Vary', 'Origin');
    }

    if (request.method === 'OPTIONS') {
      if (!allowedOrigin) {
        response.writeHead(403).end('Extension origin required.');
        return;
      }
      response.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      response.setHeader('Access-Control-Allow-Headers', 'content-type');
      if (request.headers['access-control-request-private-network'] === 'true') {
        response.setHeader('Access-Control-Allow-Private-Network', 'true');
      }
      response.writeHead(204).end();
      return;
    }

    const pathname = new URL(request.url || '/', `http://${host}`).pathname;
    if (request.method !== 'POST' || pathname !== '/event') {
      response.writeHead(404).end('Not found.');
      return;
    }
    if (!allowedOrigin) {
      response.writeHead(403).end('Chrome extension origin required.');
      return;
    }

    const chunks = [];
    let byteCount = 0;
    let tooLarge = false;
    request.on('data', chunk => {
      byteCount += chunk.length;
      if (byteCount > MAX_BODY_BYTES) {
        tooLarge = true;
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (tooLarge) {
        response.writeHead(413).end('Trace event too large.');
        return;
      }
      let event;
      try {
        event = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        response.writeHead(400).end('Invalid JSON.');
        return;
      }
      if (!event || typeof event.type !== 'string') {
        response.writeHead(400).end('Trace event type required.');
        return;
      }
      write(formatTraceEvent(event));
      response.writeHead(204).end();
    });
  });

  server.listen(port, host);
  return server;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const server = createLiveTraceServer({ port: DEFAULT_PORT });
  server.on('listening', () => {
    console.log(`TabDungeon live trace listening on http://127.0.0.1:${DEFAULT_PORT}/event`);
    console.log(formatAlgorithmGuide());
    console.log('Waiting for extension events. Press Ctrl+C to stop.');
  });
  server.on('error', error => {
    console.error(`Could not start the live trace listener: ${error.message}`);
    process.exitCode = 1;
  });
}

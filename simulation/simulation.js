import { buildDeckModel, explainRelevance, isScorableUrl } from '../core/relevance.js';
import { PARAMS } from '../core/params.js';
import { calculateExposureCreditIncrement } from '../core/exposure.js';
import { calculateReview, compareToStandard } from '../core/scheduler.js';
import { runSimulation } from '../core/simulation-model.js';

const SAMPLE_DECKS = [
  {
    id: 'javascript',
    name: 'JavaScript fundamentals',
    description: 'Programming variables functions arrays objects',
    cards: [
      { id: 'js-1', front: 'What is a JavaScript variable?', back: 'A named value that can change.' },
      { id: 'js-2', front: 'How do functions work?', back: 'Functions define reusable operations.' }
    ]
  },
  {
    id: 'datastructures',
    name: 'Data structures',
    description: 'Binary trees graphs nodes edges algorithms',
    cards: [
      { id: 'ds-1', front: 'What is binary tree traversal?', back: 'Visiting nodes using in-order, pre-order, or post-order.' },
      { id: 'ds-2', front: 'What are graph vertices?', back: 'Points connected by edges.' }
    ]
  },
  {
    id: 'history',
    name: 'Philippine history',
    description: 'Philippine independence revolution historical periods',
    cards: [
      { id: 'ph-1', front: 'What was the Philippine Revolution?', back: 'A movement for independence from Spanish rule.' }
    ]
  }
];

const state = {
  reportMarkdown: '',
  reportRows: [],
  decks: SAMPLE_DECKS.map(deck => ({
    ...deck,
    model: buildDeckModel(deck.cards, deck)
  }))
};

const $ = id => document.getElementById(id);
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&#39;', "'": '&#039;'
}[character]));

function table(headers, rows) {
  return `<table><thead><tr>${headers.map(header => `<th>${escapeHtml(header)}</th>`).join('')}</tr></thead><tbody>${rows.map(row =>
    `<tr>${row.map(cell => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`
  ).join('')}</tbody></table>`;
}

function formatTraceValue(value, key = '') {
  if (value == null) return '—';
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (typeof value === 'number') {
    if ((key === 'now' || key === 'examDate') && value > 864000000000) {
      return formatDate(value);
    }
    return Number.isInteger(value) ? String(value) : value.toFixed(3);
  }
  if (Array.isArray(value)) return value.map(item => formatTraceValue(item)).join(', ');
  if (typeof value === 'object') {
    return Object.entries(value)
      .map(([name, item]) => `${name}: ${formatTraceValue(item, name)}`)
      .join('; ');
  }
  return String(value);
}

function localDateInputValue(date) {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

function formatDate(timestamp) {
  return new Date(timestamp).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric'
  });
}

function formatPercent(value) {
  return `${(value * 100).toFixed(1)}%`;
}

function switchTab(name) {
  document.querySelectorAll('.simulation-tab').forEach(button => {
    button.classList.toggle('active', button.dataset.tab === name);
  });
  document.querySelectorAll('.simulation-view').forEach(view => {
    const active = view.id === `${name}-view`;
    view.hidden = !active;
    view.classList.toggle('active', active);
  });
}

function renderDeckOptions() {
  const select = $('relevance-deck');
  select.textContent = '';
  state.decks.forEach(deck => {
    const option = document.createElement('option');
    option.value = deck.id;
    option.textContent = deck.name;
    select.appendChild(option);
  });
  select.value = 'javascript';
}

async function tabMetadata(tabId) {
  if (!globalThis.chrome?.scripting) return {};
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => ({
        title: document.title,
        description: document.querySelector('meta[name="description"]')?.content || '',
        keywords: document.querySelector('meta[name="keywords"]')?.content || '',
        headings: [...document.querySelectorAll('h1, h2, h3')].slice(0, 10).map(node => node.textContent?.trim()).filter(Boolean)
      })
    });
    return results[0]?.result || {};
  } catch {
    return {};
  }
}

async function includeCurrentTabs() {
  if (!$('include-tabs').checked || !globalThis.chrome?.tabs) return;
  const tabs = await chrome.tabs.query({});
  const candidates = tabs.filter(tab => tab.url && isScorableUrl(tab.url)).slice(0, 10);
  const list = $('visit-list');
  list.textContent = '';
  if (!candidates.length) {
    list.textContent = 'No eligible open tabs.';
    return;
  }
  for (const tab of candidates) {
    const metadata = await tabMetadata(tab.id);
    const row = document.createElement('div');
    row.className = 'visit-row';
    row.innerHTML = `<span>${escapeHtml(metadata.title || tab.title || tab.url)}</span><button type="button">Use page</button>`;
    row.querySelector('button').addEventListener('click', () => {
      $('page-title').value = metadata.title || tab.title || tab.url;
      $('page-description').value = metadata.description || '';
      $('status').textContent = 'Open-tab metadata copied to the relevance inputs.';
    });
    list.appendChild(row);
  }
}

function setReport(markdown, rows) {
  state.reportMarkdown = markdown;
  state.reportRows = rows;
  $('calculation-report').textContent = markdown;
}

function runRelevance() {
  const deck = state.decks.find(item => item.id === $('relevance-deck').value);
  const metadata = {
    title: $('page-title').value,
    description: $('page-description').value
  };
  const dwellSeconds = Math.max(0, Number($('relevance-dwell').value) || 0);
  const explanation = explainRelevance(metadata, deck.model, PARAMS);
  const dwellMs = dwellSeconds * 1000;
  const eligible = dwellMs >= PARAMS.MIN_DWELL * 1000 && explanation.label === 'related';
  const credit = eligible
    ? calculateExposureCreditIncrement({
      previousDwellMs: 0,
      totalDwellMs: dwellMs,
      score: explanation.cosine,
      params: PARAMS
    })
    : 0;
  const creditCalculation = eligible
    ? `w = ${PARAMS.LAMBDA} × ${explanation.cosine.toFixed(3)} × min(${dwellSeconds}/${PARAMS.T_FULL}, 1) = ${credit.toFixed(3)}`
    : `w = 0 (requires a related label and at least ${PARAMS.MIN_DWELL}s dwell)`;
  const tokenRows = explanation.tokens.map(token =>
    [token.raw, token.kept ? 'yes' : 'no', token.reason, token.stemmed || '—']
  );
  const termRows = explanation.rows.filter(row => row.pageTf > 0).map(row =>
    [row.term, row.pageTf.toFixed(3), row.idf.toFixed(3), row.pageWeight.toFixed(3), row.deckWeight.toFixed(3), row.contribution.toFixed(3)]
  );
  $('relevance-results').innerHTML = [
    `<div class="result-summary"><strong>Classification: ${escapeHtml(explanation.label)}</strong><span>Similarity score: ${explanation.cosine.toFixed(3)} / 1.000</span></div>`,
    `<p><strong>Cosine calculation:</strong> ${explanation.dot.toFixed(3)} ÷ (${explanation.pageNorm.toFixed(3)} × ${explanation.deckNorm.toFixed(3)}) = ${explanation.cosine.toFixed(3)}</p>`,
    `<p><strong>Decision thresholds:</strong> related at or above ${explanation.thresholds.T_HI.toFixed(2)}; unrelated at or below ${explanation.thresholds.T_LO.toFixed(2)}; thresholds are provisional.</p>`,
    `<h3>Page token processing</h3><p>Shows which words were kept, removed, or reduced to a stem before scoring.</p>${table(['Original word', 'Used?', 'Reason', 'Stem'], tokenRows)}`,
    `<h3>Term-weight breakdown</h3><p>Only page terms that overlap the deck vocabulary are shown. Values are rounded to three decimals.</p>${termRows.length ? table(['Term', 'Page TF', 'Deck IDF', 'Page weight', 'Deck weight', 'Dot-product contribution'], termRows) : '<p>No page terms overlap this deck.</p>'}`,
    `<p><strong>Exposure credit:</strong> ${eligible ? 'Eligible' : 'Not eligible'} (${dwellSeconds} simulated seconds; minimum ${PARAMS.MIN_DWELL}s). ${escapeHtml(creditCalculation)}</p>`
  ].join('');
  const rows = [
    ['section', 'deck', 'cosine_similarity', 'label', 'simulated_dwell_seconds', 'exposure_credit'],
    ['relevance', deck.name, explanation.cosine.toFixed(6), explanation.label, dwellSeconds, credit.toFixed(6)]
  ];
  setReport([
    '# TabDungeon relevance calculation',
    '',
    `Deck: ${deck.name}`,
    `Cosine: ${explanation.cosine.toFixed(6)}`,
    `Formula: cos = ${explanation.dot.toFixed(6)} / (${explanation.pageNorm.toFixed(6)} × ${explanation.deckNorm.toFixed(6)}) = ${explanation.cosine.toFixed(6)}`,
    `Label: ${explanation.label}`,
    `Thresholds: T_HI=${explanation.thresholds.T_HI} (provisional), T_LO=${explanation.thresholds.T_LO} (provisional)`,
    `Credit: ${creditCalculation}`
  ].join('\n'), rows);
  $('status').textContent = 'Relevance calculation complete.';
}

function runScheduler() {
  const todayInput = $('sched-today').value;
  const examInput = $('sched-exam').value;
  const today = todayInput ? new Date(`${todayInput}T00:00:00`).getTime() : 0;
  const examDate = examInput ? new Date(`${examInput}T23:59:59`).getTime() : null;
  const card = {
    interval: Number($('sched-base').value) || 0,
    baseInterval: Number($('sched-base').value) || 0,
    repetitions: Number($('sched-repetitions').value) || 0,
    easeFactor: Number($('sched-ease').value) || 2.5,
    exposureCredit: Number($('sched-credit').value) || 0,
    lapses: 0
  };
  const quality = Number($('sched-quality').value);
  const context = { now: today, deck: examDate ? { examDate } : {}, params: PARAMS };
  const adjusted = calculateReview(card, quality, context);
  const standard = compareToStandard(card, quality, context);
  const rows = adjusted.trace.map(step => {
    const standardStep = standard.trace.find(item => item.id === step.id);
    return [
      step.label,
      step.formula,
      formatTraceValue(step.inputs),
      formatTraceValue(step.result),
      formatTraceValue(standardStep?.result)
    ];
  });
  $('scheduler-results').innerHTML =
    `<div class="result-summary"><strong>Next interval with exposure: ${adjusted.interval.toFixed(2)} days</strong><span>Next due: ${formatDate(adjusted.dueAt)}</span></div>` +
    `<p><strong>Standard SM-2 interval:</strong> ${standard.interval.toFixed(2)} days. The table shows how each calculation step differs.</p>` +
    table(['Calculation step', 'Formula', 'Inputs', 'With exposure', 'Standard SM-2'], rows);
  const reportRows = [
    ['section', 'step', 'formula', 'inputs', 'with_exposure', 'standard_sm2'],
    ...adjusted.trace.map(step => [
      'scheduler',
      step.label,
      step.formula,
      formatTraceValue(step.inputs),
      formatTraceValue(step.result),
      formatTraceValue(standard.trace.find(item => item.id === step.id)?.result)
    ])
  ];
  setReport([
    '# TabDungeon scheduler calculation',
    '',
    `Next interval with exposure: ${adjusted.interval.toFixed(2)} days`,
    `Next due date with exposure: ${formatDate(adjusted.dueAt)}`,
    `Standard SM-2 interval: ${standard.interval.toFixed(2)} days`,
    `Standard SM-2 next due date: ${formatDate(standard.dueAt)}`,
    '',
    ...adjusted.trace.map(step => {
      const standardStep = standard.trace.find(item => item.id === step.id);
      return `## ${step.label}\nFormula: ${step.formula}\nInputs: ${formatTraceValue(step.inputs)}\nWith exposure: ${formatTraceValue(step.result)}\nStandard SM-2: ${formatTraceValue(standardStep?.result)}`;
    })
  ].join('\n'), reportRows);
  $('status').textContent = 'Scheduler calculation complete.';
}

function runCompare() {
  const boost = Number($('compare-boost').value);
  const profile = $('compare-profile').value;
  const horizon = Number($('compare-horizon').value) || 60;
  const seed = Number($('compare-seed').value) || 123456;
  const variants = [
    ['standard', false],
    ['exposure-one-sided', false],
    ['exposure-two-sided', false],
    ['standard', true],
    ['exposure-one-sided', true],
    ['exposure-two-sided', true]
  ];
  const metrics = variants.map(([variant, deadline]) => runSimulation({
    seed,
    learners: 1,
    horizon,
    boost,
    profile,
    variant,
    deadline,
    examDay: horizon
  }));
  const variantLabels = {
    standard: 'Standard SM-2',
    'exposure-one-sided': 'Exposure-adjusted (one-sided)',
    'exposure-two-sided': 'Exposure-adjusted (two-sided)'
  };
  $('compare-results').innerHTML = table(
    ['Schedule', 'Exam deadline cap', 'Reviews/card', 'Mean recall at review', 'Lapses/learner', 'Predicted exam-day recall'],
    metrics.map(metric => [
      variantLabels[metric.variant],
      metric.deadline ? 'Applied' : 'Not applied',
      metric.reviewsPerCard.toFixed(2),
      formatPercent(metric.meanRecallAtReview),
      metric.lapses.toFixed(2),
      formatPercent(metric.predictedRecallOnExamDay)
    ])
  );
  const rows = [
    ['schedule', 'exam_deadline_cap_applied', 'reviews_per_card', 'mean_recall_at_review_probability', 'average_lapses_per_learner', 'predicted_exam_day_recall_probability'],
    ...metrics.map(metric => [
      variantLabels[metric.variant],
      metric.deadline ? 'true' : 'false',
      metric.reviewsPerCard.toFixed(6),
      metric.meanRecallAtReview.toFixed(6),
      metric.lapses.toFixed(6),
      metric.predictedRecallOnExamDay.toFixed(6)
    ])
  ];
  setReport([
    '# TabDungeon simulation comparison',
    '',
    'Model-based feasibility evidence only; these are not results from real learners.',
    `BOOST assumption=${boost}; exposure profile=${profile}; horizon=${horizon} days; random seed=${seed}.`,
    '',
    ...metrics.map(metric =>
      `${variantLabels[metric.variant]}; exam deadline cap=${metric.deadline ? 'applied' : 'not applied'}; reviews/card=${metric.reviewsPerCard.toFixed(2)}; mean modeled recall at review=${formatPercent(metric.meanRecallAtReview)}; average lapses/learner=${metric.lapses.toFixed(2)}; predicted exam-day recall=${formatPercent(metric.predictedRecallOnExamDay)}`
    )
  ].join('\n'), rows);
  $('status').textContent = 'Comparison complete.';
}

function downloadCsv() {
  if (!state.reportRows.length) {
    $('status').textContent = 'Run a calculation before downloading CSV.';
    return;
  }
  const csv = state.reportRows.map(row => row.map(value => {
    const text = String(value ?? '');
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }).join(',')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'tabdungeon-calculation.csv';
  anchor.click();
  URL.revokeObjectURL(url);
}

document.querySelectorAll('.simulation-tab').forEach(button =>
  button.addEventListener('click', () => switchTab(button.dataset.tab))
);
$('include-tabs').addEventListener('change', () => includeCurrentTabs().catch(error => {
  $('status').textContent = `Could not read open tabs: ${error.message}`;
}));
$('run-relevance').addEventListener('click', runRelevance);
$('run-scheduler').addEventListener('click', runScheduler);
$('run-compare').addEventListener('click', runCompare);
$('copy-report').addEventListener('click', async () => {
  await navigator.clipboard.writeText(state.reportMarkdown);
  $('status').textContent = 'Calculation report copied.';
});
$('download-csv').addEventListener('click', downloadCsv);

renderDeckOptions();
$('sched-today').value = localDateInputValue(new Date());

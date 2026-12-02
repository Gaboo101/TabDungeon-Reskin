// Generates docs/UNIT_TEST_REPORT.md from a real test run (so the report cannot drift from the code).
// Usage: node scripts/make-test-report.js        (npm run test-report)
import { spawnSync } from 'node:child_process';
import { readdirSync, writeFileSync, mkdirSync } from 'node:fs';

const run = (args) => {
  const result = spawnSync(process.execPath, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw result.error;
  const output = `${result.stdout || ''}${result.stderr || ''}`;
  if (result.status !== 0) throw new Error(`Test command failed:\n${output}`);
  return output;
};
const files = readdirSync('tests').filter(f => f.endsWith('.test.js')).sort();
const moduleByFile = {
  'background-e2e.test.js': 'background/index.js (mocked Chrome API)',
  'background-exposure.test.js': 'core/exposure.js and background/index.js',
  'base-interval.test.js': 'core/scheduler.js, core/params.js, state/study-state.js',
  'chat-avatar.test.js': 'sidepanel/chat.js',
  'deck-manager.test.js': 'deck-manager/deck-manager.js',
  'deck-utils.test.js': 'state/deck-utils.js',
  'due-arena-icon.test.js': 'game/arena.js and sidepanel/flashcards.js',
  'due-count.test.js': 'core/scheduler.js',
  'exam-date.test.js': 'sidepanel/flashcards.js and deck-manager/deck-manager.js',
  'game-rules.test.js': 'game/game-rules.js',
  'game-state-sprite.test.js': 'game/game-state.js, game/sprite-engine.js, game/asset-map.js',
  'gemini-hygiene.test.js': 'sidepanel/chat.js and background/index.js',
  'guide-chat-layout.test.js': 'sidepanel/sidepanel.html and sidepanel/styles.css',
  'live-trace.test.js': 'core/live-trace.js and scripts/live-trace.js',
  'relevance-model.test.js': 'core/relevance-model.js',
  'relevance.test.js': 'core/relevance.js and core/params.js',
  'scheduler-trace.test.js': 'core/scheduler.js',
  'scheduler.test.js': 'core/scheduler.js',
  'showcase-state.test.js': 'core/showcase-state.js',
  'simulation-model.test.js': 'core/simulation-model.js',
  'stats-view.test.js': 'sidepanel/stats.js',
  'study-state.test.js': 'state/study-state.js',
  'test-card-exit.test.js': 'sidepanel/sidepanel.html and sidepanel/flashcards.js',
  'wording.test.js': 'manifest.json, sidepanel/sidepanel.html, background/index.js'
};
const whiteBoxFiles = new Set([
  'chat-avatar.test.js',
  'deck-manager.test.js',
  'due-arena-icon.test.js',
  'exam-date.test.js',
  'gemini-hygiene.test.js',
  'guide-chat-layout.test.js',
  'stats-view.test.js',
  'test-card-exit.test.js',
  'wording.test.js'
]);
const unitTestCases = [];
for (const file of files) {
  const out = run(['--test', '--test-reporter=tap', `tests/${file}`]);
  const results = [...out.matchAll(/^(not )?ok \d+ - (.+)$/gm)];
  if (results.length === 0) throw new Error(`No test results found for ${file}`);
  if (results.some(result => result[1])) throw new Error(`A test failed in ${file}`);
  for (const result of results) {
    let description = result[2].trim();
    if (file === 'scheduler.test.js' && description === `tests/${file}`) {
      description = 'Review success, failure reset, exposure-credit consumption, and exam deadline cap';
    }
    const whiteBox = whiteBoxFiles.has(file) || (
      file === 'background-exposure.test.js' &&
      /^(deck model lookup|background relevance calls|worker persists)/.test(description)
    );
    unitTestCases.push({
      file,
      module: moduleByFile[file] || file,
      description,
      type: whiteBox ? 'White-box' : 'Black-box',
      expected: whiteBox
        ? 'PASS — source-level assertion matched the expected contract.'
        : 'PASS — behavioral assertion matched the expected result.'
    });
  }
}
const totalTests = unitTestCases.length;
const priorityTestKeys = [
  ['relevance.test.js', 'binary-tree page is related to data structures'],
  ['relevance.test.js', 'music and shopping pages are not related'],
  ['relevance.test.js', 'empty metadata is uncertain with zero score'],
  ['scheduler-trace.test.js', 'calculateReview trace matches returned schedule values'],
  ['base-interval.test.js', 'deadline cap can reduce an adjusted interval below the base interval'],
  ['background-e2e.test.js', 'credit keeps accumulating over a long stay but stops at LAMBDA x score per page per day'],
  ['background-e2e.test.js', 'tracking survives a service worker restart'],
  ['showcase-state.test.js', 'showcase makes two existing cards due and leaves other decks and content unchanged'],
  ['deck-utils.test.js', 'only archived decks can be permanently deleted, with their own cards'],
  ['due-count.test.js', 'due count uses card schedule dueAt'],
  ['simulation-model.test.js', 'simulation is deterministic for a fixed seed'],
  ['gemini-hygiene.test.js', 'Gemini API key is sent by header and never by URL']
];
const priorityTestCases = priorityTestKeys.map(([file, description]) => {
  const testCase = unitTestCases.find(candidate =>
    candidate.file === file && candidate.description === description
  );
  if (!testCase) throw new Error(`Priority test case not found: ${file} — ${description}`);
  return testCase;
});
const cov = run([
  '--test',
  '--experimental-test-coverage',
  '--test-coverage-exclude=tests/**',
  '--test-reporter=spec',
  ...files.map(file => `tests/${file}`)
]);
const coverageSection = cov.match(/start of coverage report([\s\S]*?)end of coverage report/);
if (!coverageSection) throw new Error('Node did not produce a coverage report');
const covLines = coverageSection[1]
  .split(/\r?\n/)
  .map(line => line.replace(/^\s*(?:ℹ|#)\s?/, '').trimEnd())
  .filter(line => line.includes('|') && !/^[-\s|]+$/.test(line));
const featureRequirements = [
  ['FR-01', 'Feature', 'Deck and card management', 'Create topic decks, add and edit flashcards, and archive decks before permanent deletion.', 'High', 'Decks and cards remain associated correctly; archived decks are excluded from active study; permanent deletion is restricted to archived decks.'],
  ['FR-02', 'Feature', 'Due-card review', 'Show cards for review according to each card schedule and support the available review ratings.', 'High', 'Due counts use card dueAt values and review ratings update the schedule as expected.'],
  ['FR-03', 'Technical', 'SM-2 scheduling', 'Calculate repetitions, ease, intervals, lapses, and next due dates deterministically.', 'High', 'Successful and failed reviews produce the expected schedule; exposure and exam caps are respected.'],
  ['FR-04', 'Technical', 'Topic relevance scoring', 'Compare active-page metadata with a deck topic and classify it as related, unrelated, or uncertain.', 'High', 'Scoring is deterministic; low-information pages remain uncertain and unsupported URLs are not scored.'],
  ['FR-05', 'Technical', 'Exposure credit', 'Accumulate bounded exposure credit from eligible, actively viewed related pages.', 'High', 'Ineligible, unrelated, or below-threshold dwell earns no credit; eligible credit respects configured caps.'],
  ['FR-06', 'Feature', 'Exam-date handling', 'Store an optional deck exam date and apply a deadline cap to a card interval.', 'High', 'Changing a deck exam date does not overwrite card dueAt values; the deadline cap is applied at review.'],
  ['FR-07', 'Technical', 'Background tracking', 'Track active-page relevance and persist state across service-worker restarts.', 'High', 'Mocked runtime tests verify message handling, state rehydration, and elapsed-time limits.'],
  ['FR-08', 'Feature', 'Study simulation', 'Run deterministic study scenarios and compare exposure-adjusted scheduling with standard SM-2.', 'Medium', 'A fixed seed produces repeatable results and the standard baseline remains available.'],
  ['FR-09', 'Feature', 'Deck manager interface', 'Provide deck search, archive view, sorting, customization, and paginated card lists.', 'Medium', 'Source-level interface checks find the required controls and archived-only deletion guard.'],
  ['FR-10', 'Technical', 'Guide request hygiene', 'Keep the optional Guide API key out of request URLs.', 'High', 'Source-level check confirms the key is sent in a request header, not a URL.']
];
const testLevels = [
  ['Relevance classifier and model', '[x]', '[ ]', '[ ]', '[ ]'],
  ['SM-2 scheduler and simulation model', '[x]', '[ ]', '[ ]', '[ ]'],
  ['Exposure tracking and background service worker', '[x]', '[x]', '[ ]', '[ ]'],
  ['Study-state migration and deck utilities', '[x]', '[ ]', '[ ]', '[ ]'],
  ['Game rules and sprite engine', '[x]', '[ ]', '[ ]', '[ ]'],
  ['Side-panel and deck-manager source contracts', '[x]', '[ ]', '[ ]', '[ ]']
];
const integrationTechniques = [
  ['Relevance classifier', '[ ]', '[x]', '[x]', '[x]'],
  ['SM-2 scheduler', '[ ]', '[x]', '[x]', '[x]'],
  ['Exposure and background tracking', '[ ]', '[x]', '[x]', '[x]'],
  ['Study state and deck utilities', '[ ]', '[x]', '[x]', '[ ]'],
  ['Study simulation', '[ ]', '[x]', '[ ]', '[x]'],
  ['Game rules and sprite engine', '[ ]', '[x]', '[x]', '[x]']
];
const defectLog = [
  ['BUG-01', 'game/arena.js and sprite engine', 'Intermittently, during a due-deck animation, the warrior may not return to idle after jumping and attacking, and the torch may disappear.', 'Medium', 'Open — reproduce the animation sequence, correct the reset/torch visibility, and add a regression test. This behavior is not covered by the current suite.']
];
const userSteps = [
  'Create or load a topic deck with flashcards and optionally set its exam date.',
  'Open a page related to the deck and evaluate its title, description, headings, and keywords.',
  'Open an unrelated, text-light, or unsupported page and check that it is not incorrectly marked related.',
  'Keep a related page active and focused long enough to earn exposure credit, then check idle, unfocused, and unrelated cases.',
  'Review a due card with different ratings and check how its interval, repetitions, and lapse count change.',
  'Review cards with exposure credit and an exam deadline to verify the interval adjustment and deadline cap.',
  'Restart the background worker and confirm eligible tracking state is restored without counting excessive sleep time.',
  'Run the same seeded study simulation more than once and compare it with the standard SM-2 baseline.',
  'Check due-card counts, exam-date handling, deck archiving, and the restriction on permanent deletion.',
  'Review the side-panel deck, due-card, guide, and statistics views.'
];
const acceptanceCriteria = [
  'Page relevance scores and labels are deterministic; insufficient metadata remains uncertain, and unsupported URLs are excluded.',
  'Exposure credit is earned only for eligible related-page activity, respects dwell and daily caps, and survives supported worker restarts.',
  'Review ratings update SM-2 scheduling correctly; failed reviews reset the schedule, and exposure adjustments remain bounded.',
  'Exam deadlines cap review intervals, while due counts continue to use each card schedule.',
  'Deck-state migration preserves existing data, archived decks are excluded from active study, and permanent deletion is limited to archived decks.',
  'Seeded simulations are repeatable and report results separately from the standard SM-2 baseline.',
  'Mocked background-runtime checks cover message handling and persisted tracking; source-level interface checks pass.',
  'All automated tests pass; no live Chrome system or manual acceptance testing was performed.'
];
const formatTable = (headers, rows) => {
  const cell = value => String(value).replace(/\|/g, '/');
  return [
    `| ${headers.join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...rows.map(row => `| ${row.map(cell).join(' | ')} |`)
  ].join('\n');
};

let md = `# TabDungeon Testing Report\n\n`;
md += `Generated by \`scripts/make-test-report.js\` on ${new Date().toISOString().slice(0, 10)}. Node ${process.version}.\n\n`;
md += `## Feature / Acceptance Matrix\n\n`;
md += formatTable(
  ['ID', 'Type', 'Item', 'Description', 'Priority', 'Acceptance Criteria'],
  featureRequirements
) + '\n\n';
md += `## Step 1: Unit Testing — Priority Cases\n\n`;
md += `The table below lists the most important representative cases. The full automated run still covers all ${totalTests} tests.\n\n`;
md += formatTable(
  ['Module', 'Test Case Description', 'Type (Black/White-box)', 'Expected Outcome / Error Handling'],
  priorityTestCases.map(testCase => [testCase.module, testCase.description, testCase.type, testCase.expected])
) + '\n\n';
md += `## Step 2: Test Level Coverage\n\n`;
md += formatTable(['Module', 'Unit', 'Integration', 'System', 'Acceptance'], testLevels) + '\n\n';
md += `A checked cell means that level is represented in the automated suite. System testing in Chrome and user acceptance testing were not run.\n\n`;
md += `## Step 3: Integration Strategy\n\n`;
md += `**Chosen strategy: Bottom-up integration.** Pure relevance, scheduling, exposure, simulation, and state modules are tested individually before the background service-worker behavior is exercised with mocked Chrome APIs. This suite does not include a live-browser system test.\n\n`;
md += `## Step 4: Object-Oriented Integration Techniques\n\n`;
md += formatTable(
  ['Module', 'Thread-Based', 'Use-Based', 'Fault-Based', 'Scenario-Based'],
  integrationTechniques
) + '\n\n';
md += `A checked cell indicates test cases using that style. Thread-based integration was not exercised; the service-worker checks use a mocked, single-process Chrome API.\n\n`;
md += `## Step 5: Bug / Defect Log\n\n`;
md += formatTable(
  ['Bug ID', 'Module', 'Description', 'Severity', 'Resolution / Fix'],
  defectLog
) + '\n\n';
md += `## Step 6: Validation / User Testing\n\n`;
md += `### Steps a user would perform:\n\n`;
md += userSteps.map((step, index) => `${index + 1}. ${step}`).join('\n') + '\n\n';
md += `### Acceptance criteria:\n\n`;
md += acceptanceCriteria.map(criterion => `- ${criterion}`).join('\n') + '\n\n';
md += `## Automated Test Execution\n\n`;
md += `- Result: **${totalTests} tests across ${files.length} test files passed; 0 failed.**\n`;
md += `- Coverage (source files imported by tests; test files excluded):\n\n\`\`\`\n${covLines.join('\n')}\n\`\`\`\n`;
md += `\nThe validation workflow is a proposed user-level checklist, not evidence that manual user testing occurred. Some interface tests inspect source contracts rather than rendering the UI. Coverage applies only to source files loaded by the tests, not the entire extension; line coverage indicates executed code, not correctness.\n`;
mkdirSync('docs', { recursive: true });
writeFileSync('docs/UNIT_TEST_REPORT.md', md);
console.log(`docs/UNIT_TEST_REPORT.md written: ${totalTests} tests passed across ${files.length} files`);

import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

const testFiles = readdirSync('tests')
  .filter(file => file.endsWith('.test.js'))
  .sort();
let totalPassed = 0;
let totalFailed = 0;
let filesPassed = 0;

console.log('TabDungeon test run');
console.log('Cases are grouped by test file. DATA FLOW lines show important before/after values.\n');

for (const file of testFiles) {
  const result = spawnSync(process.execPath, [
    '--test',
    '--test-reporter=tap',
    join('tests', file)
  ], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024
  });
  const output = `${result.stdout || ''}${result.stderr || ''}`;
  const cases = [...output.matchAll(/^(not )?ok \d+ - (.+)$/gm)];
  const failures = cases.filter(match => Boolean(match[1]));
  const passed = cases.length - failures.length;
  totalPassed += passed;
  totalFailed += failures.length || (result.status === 0 ? 0 : 1);
  if (!failures.length && result.status === 0 && cases.length > 0) filesPassed += 1;

  console.log(`${failures.length || result.status !== 0 ? 'FAIL' : 'PASS'} ${file} (${passed}/${cases.length} cases)`);
  for (const match of cases) {
    const description = match[2].trim();
    const displayDescription = file === 'scheduler.test.js' &&
      /^tests[\\/]+scheduler\.test\.js$/.test(description)
      ? 'SM-2 review behavior and schedule updates'
      : description;
    console.log(`  ${match[1] ? '✗' : '✓'} ${displayDescription}`);
  }

  const diagnostics = output.split(/\r?\n/)
    .map(line => line.match(/^\s*# (?!Subtest:)(.+)$/)?.[1]?.trim())
    .filter(line => Boolean(line) && !/^(tests|suites|pass|fail|cancelled|skipped|todo|duration_ms)\b/.test(line));
  for (const diagnostic of diagnostics) {
    console.log(`    DATA FLOW: ${diagnostic}`);
  }

  if (result.error) {
    console.error(`  Runner error: ${result.error.message}`);
  } else if (result.status !== 0) {
    console.error(output.trim());
  } else if (cases.length === 0) {
    totalFailed += 1;
    console.error('  No test results were reported.');
  }
}

console.log(`\nResult: ${totalPassed} passed, ${totalFailed} failed across ${filesPassed}/${testFiles.length} test files.`);
if (totalFailed > 0) process.exitCode = 1;

// Opt-in production smoke test. Creates one disposable fan, no messages.
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const site = 'https://app-production-7bdbed3d.up.railway.app';
const evaluator = fileURLToPath(new URL('../../backend/load/evaluator.js', import.meta.url));
const report = 'latency-series-' + Date.now() + '.json';
console.log('Writing live measurements to', report);
const browser = await chromium.launch();
const runs = [];

async function exerciseDashboard(page) {
  const live = page.getByRole('region', { name: 'Scoreboard' }).getByText('Live', { exact: true });
  await live.waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 390));
  const first = page.getByRole('list', { name: 'Recent deliveries' }).getByRole('listitem').first();
  await first.waitFor();
  const seq = Number(await first.getAttribute('data-seq'));
  await page.getByRole('tab', { name: 'Scorecard' }).click();
  await page.getByRole('table').first().waitFor();
  await page.getByRole('tab', { name: 'Commentary' }).click();
  await page.waitForFunction(last => Number(document.querySelector('[data-seq]')?.dataset.seq) > last, seq);
}

try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(15000);
  await page.goto(site);
  await page.getByRole('button', { name: 'Sign up', exact: true }).click();
  await page.getByLabel('Display name').fill('Latency check');
  await page.getByLabel('Email address').fill(crypto.randomUUID() + '@example.invalid');
  await page.getByLabel('Password', { exact: true }).fill('Test24!' + crypto.randomUUID());
  await page.getByRole('button', { name: 'Create account' }).click();
  await exerciseDashboard(page);

  for (let i = 0; i < 6; i++) {
    const args = [evaluator, site];
    if (i === 5) args.push('--extended');
    const child = spawn(process.execPath, args);
    let output = '', error = '', cycles = 0;
    child.stdout.on('data', data => { output += data; });
    child.stderr.on('data', data => { error += data; });
    const closed = once(child, 'close');
    try {
      do {
        await page.reload();
        await exerciseDashboard(page);
        cycles++;
      } while (child.exitCode === null && !child.signalCode);
    } finally {
      if (child.exitCode === null && !child.signalCode) child.kill();
    }
    const [code] = await closed;
    const result = output.trim() ? JSON.parse(output) : {};
    runs.push({ ...result, code, cycles, error: error.trim() });
    writeFileSync(report, JSON.stringify(runs, null, 2) + '\n');
    console.log(i + 1, { code, cycles, maxMs: result.maxDeliveryMs, dispatchMs: result.maxDispatchMs }, error.trim());
    if (code !== 0) process.exitCode = 1;
  }
} finally {
  await browser.close();
}

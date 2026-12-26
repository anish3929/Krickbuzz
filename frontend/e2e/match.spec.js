import { randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';

// The opt-in Railway run shares one fan across dashboard flows. Keep the
// rotating cookie only in process memory. Local CI still uses fresh contexts.
let liveCookies;
const live = process.env.KRIKBUZZ_LIVE_TEST === '1';
test.afterEach(async ({ page }) => {
  if (live) liveCookies = await page.context().cookies();
});

async function signUp(page, fresh = false) {
  if (live && !fresh && liveCookies?.length) {
    await page.context().addCookies(liveCookies);
    await page.goto('/');
    await expect(page.getByRole('region', { name: 'Scoreboard' })).toBeVisible();
    return;
  }
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Log in to Krikbuzz' })).toBeVisible();
  await page.getByRole('button', { name: 'Sign up', exact: true }).click();
  await page.getByLabel('Display name').fill('Regression Fan');
  const account = { email: `fan-${randomUUID()}@example.invalid`, password: 'Test24!' + randomUUID() };
  await page.getByLabel('Email address').fill(account.email);
  await page.getByLabel('Password', { exact: true }).fill(account.password);
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Scoreboard' })).toBeVisible();
  return account;
}

test('signup unlocks dashboard tabs, sample results, highlights, rankings and logout', async ({ page }, info) => {
  const account = await signUp(page, true);
  await page.reload();
  await expect(page.getByRole('region', { name: 'Scoreboard' })).toBeVisible();
  await expect(page.getByRole('heading', { name: /India vs Australia|Australia vs India/ })).toBeVisible();
  const latest = page.getByRole('list', { name: 'Recent deliveries' }).getByRole('listitem').first();
  const startingSeq = Number(await latest.getAttribute('data-seq'));
  await expect.poll(async () => Number(await latest.getAttribute('data-seq')), { timeout: 5000 }).toBeGreaterThan(startingSeq);
  await page.getByRole('button', { name: 'Boundaries' }).click();
  const deliveries = page.getByRole('list', { name: 'Recent deliveries' }).getByRole('listitem');
  expect(await deliveries.count()).toBeGreaterThan(0);
  for (const text of await deliveries.allTextContents()) expect(text).toMatch(/(?:4|6) runs/);
  const feed = page.getByRole('tab', { name: 'Commentary' });
  await feed.focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Scorecard' })).toBeFocused();
  await expect(page.getByRole('table')).toBeVisible();
  await page.getByRole('combobox', { name: 'Match' }).selectOption('mock-coastal-derby');
  await expect(page.getByRole('table').getByRole('row')).toHaveCount(3);
  await page.getByText(/Innings 1 player stats/).click();
  await expect(page.getByRole('table', { name: 'Batting' })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Bowling' })).toBeVisible();
  await page.getByText(/Innings 1 player stats/).click();
  await page.getByRole('tab', { name: 'Commentary' }).click();
  const showMore = page.getByRole('button', { name: 'Show more deliveries' });
  for (let i = 0; i < 6; i++) await showMore.click();
  await page.getByRole('button', { name: 'Load older deliveries' }).click();
  await showMore.click();
  const older = page.getByRole('list', { name: 'Recent deliveries' }).getByRole('listitem');
  await expect(older).toHaveCount(96);
  const sequences = await older.evaluateAll(rows => rows.map(row => Number(row.dataset.seq)));
  expect(sequences.every((seq, index) => seq === sequences[0] - index)).toBe(true);
  await expect(page.getByRole('region', { name: 'Scoreboard' }).getByText(/won by|Match tied/)).toBeVisible();

  await page.getByRole('tab', { name: 'Highlights' }).click();
  await expect(page.getByRole('tabpanel', { name: 'Highlights' }).getByRole('listitem')).toHaveCount(6);
  await page.getByRole('tab', { name: 'Ranks' }).click();
  await expect(page.getByRole('tabpanel', { name: 'Ranks' }).getByText('10 pts')).toBeVisible();
  await page.screenshot({ path: info.outputPath('match-centre.png'), fullPage: true });
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page.getByRole('heading', { name: 'Log in to Krikbuzz' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Scoreboard' })).toHaveCount(0);
  await page.getByLabel('Email address').fill(account.email);
  await page.getByLabel('Password', { exact: true }).fill('IncorrectPassword123!');
  await page.getByRole('button', { name: 'Log in', exact: true }).last().click();
  await expect(page.getByRole('alert')).toHaveText('Invalid credentials');
  await page.getByLabel('Password', { exact: true }).fill(account.password);
  await page.getByRole('button', { name: 'Log in', exact: true }).last().click();
  await expect(page.getByRole('region', { name: 'Scoreboard' })).toBeVisible();
});

test('predicts, sends chat, and submits an editable voice draft to grounded Ask', async ({ page }) => {
  await page.addInitScript(() => {
    window.SpeechRecognition = class {
      start() {
        queueMicrotask(() => {
          this.onresult({ results: [{ isFinal: true, 0: { transcript: 'What is the score?' } }] });
          this.onend();
        });
      }
      abort() {}
      stop() { this.onend(); }
    };
  });
  await signUp(page);
  await page.getByRole('button', { name: 'Open fan zone' }).click();
  const submit = page.getByRole('button', { name: 'Submit prediction' });
  await expect(submit).toBeDisabled();
  await page.getByRole('radio', { name: '0-5 runs' }).check();
  await expect(submit).toBeEnabled();
  await page.getByText('6-10', { exact: true }).click();
  await expect(page.getByRole('radio', { name: '6-10 runs' })).toBeChecked();
  await submit.click();
  await expect(page.getByRole('status').filter({ hasText: 'Prediction submitted' })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Your predictions' })).toContainText('6-10 runs');

  const chatText = `What a delivery! ${randomUUID().slice(0, 8)}`;
  await page.getByRole('tab', { name: 'Chat' }).click();
  await page.getByLabel('Message').fill(chatText);
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect(page.getByRole('list', { name: 'Recent chat' }).getByText(chatText)).toBeVisible();

  await page.getByRole('tab', { name: 'Ask' }).click();
  await page.getByRole('button', { name: 'Top scorer', exact: true }).click();
  const question = page.getByRole('textbox', { name: 'Question', exact: true });
  await expect(question).toHaveValue('Who is the top scorer?');
  await page.getByRole('button', { name: 'Speak question' }).click();
  await expect(question).toHaveValue('What is the score?');
  await expect(page.getByText(/are \d+\/\d+ after/)).toHaveCount(0);
  await page.getByRole('button', { name: 'Ask the match' }).click();
  await expect(page.getByText(/are \d+\/\d+ after/)).toBeVisible();
});

test('wicket alerts opt in and out explicitly with a browser push adapter', async ({ page }) => {
  const endpoint = 'https://fcm.googleapis.com/fcm/send/browser-test';
  const requests = [];
  let confirmed = false;
  await page.addInitScript(({ endpoint }) => {
    const subscription = { endpoint, toJSON: () => ({ endpoint, keys: { p256dh: 'A'.repeat(87), auth: 'B'.repeat(22) } }) };
    let current = null;
    Object.defineProperty(Notification, 'requestPermission', { value: async () => 'granted' });
    Object.defineProperty(ServiceWorkerRegistration.prototype, 'pushManager', {
      get: () => ({ getSubscription: async () => current, subscribe: async () => { current = subscription; return current; } })
    });
  }, { endpoint });
  await page.route('**/api/push/config', route => route.fulfill({ json: { publicKey: 'A'.repeat(87) } }));
  await page.route('**/wicket-alerts/status', route => route.fulfill({
    json: { subscribed: confirmed, test: confirmed ? { confirmedAt: Date.now() } : null }
  }));
  await page.route('**/wicket-alerts/test', route => {
    expect(route.request().postDataJSON()).toEqual({ endpoint });
    confirmed = true;
    return route.fulfill({ status: 202, json: { accepted: true } });
  });
  await page.route(/\/api\/matches\/demo\/wicket-alerts(?:\/unsubscribe)?$/, route => {
    const subscribed = !route.request().url().endsWith('/unsubscribe');
    requests.push({ subscribed, endpoint: route.request().postDataJSON().endpoint });
    return route.fulfill({ json: { subscribed } });
  });
  await signUp(page);
  await page.getByRole('button', { name: 'Enable wicket alerts' }).click();
  await expect(page.getByText('Wicket alerts turned on for this match.')).toBeVisible();
  await page.getByRole('button', { name: 'Send test alert' }).click();
  await expect(page.getByText(/Test alert confirmed on this device/)).toBeVisible();
  await page.getByRole('button', { name: 'Turn off wicket alerts' }).click();
  await expect(page.getByText('Wicket alerts turned off.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Send test alert' })).toHaveCount(0);
  expect(requests).toEqual([{ subscribed: true, endpoint }, { subscribed: false, endpoint }]);
});

test('two signed-in fans see live chat and a rejected message stays private', async ({ page, browser, baseURL }) => {
  const other = await browser.newContext({ baseURL });
  try {
    const viewer = await other.newPage();
    await signUp(page);
    await signUp(viewer, true);
    for (const client of [page, viewer]) {
      await client.getByRole('tab', { name: 'Chat' }).click();
      await expect(client.getByRole('region', { name: 'Scoreboard' }).getByText('Live', { exact: true })).toBeVisible();
    }
    const text = `Great match ${randomUUID()}`;
    const input = page.getByRole('textbox', { name: 'Message' });
    await input.fill(text);
    await page.getByRole('button', { name: 'Send message' }).click();
    await expect(viewer.getByRole('list', { name: 'Recent chat' }).getByText(text)).toBeVisible();
    await input.fill('You are an idiot');
    await page.getByRole('button', { name: 'Send message' }).click();
    await expect(page.getByRole('alert')).toHaveText('Message blocked by moderation');
    await expect(input).toHaveValue('You are an idiot');
    await expect(viewer.getByText('You are an idiot')).toHaveCount(0);
  } finally {
    await other.close();
  }
});

test('the sign-up flow rejects weak passwords and lets the fan correct them', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Sign up', exact: true }).click();
  await page.getByLabel('Display name').fill('Password Fan');
  await page.getByLabel('Email address').fill(`fan-${randomUUID()}@example.invalid`);
  const password = page.getByLabel('Password', { exact: true });
  await password.fill('lowercase123');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('alert')).toContainText('uppercase and lowercase');
  await password.fill('CricketFan123!' + randomUUID());
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('region', { name: 'Scoreboard' })).toBeVisible();
});

test('mobile layout honors reduced motion and reloads the public scorecard offline', async ({ page, context }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await signUp(page);
  await expect(page.getByRole('region', { name: 'Scoreboard' }).getByText('Live', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await expect(page.locator('.mc-score-number')).toHaveCSS('animation-name', 'none');
  await page.screenshot({ path: info.outputPath('mobile-match-centre.png'), fullPage: true });
  await page.waitForFunction(async () => {
    const cache = await caches.open('krikbuzz-public-scorecard-v1');
    return Boolean(navigator.serviceWorker.controller && await cache.match('/_offline/scorecard'));
  });
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('region', { name: 'Saved scorecard' })).toBeVisible();
  await expect(page.getByText('Offline · Saved scorecard')).toBeVisible();
  await expect(page.getByText(/Last saved/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Submit prediction' })).toHaveCount(0);
});

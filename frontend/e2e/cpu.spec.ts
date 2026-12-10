import { expect, test } from '@playwright/test';
import { customerRows, goTab, start } from './helpers';

/** CPU usage of the bot instances: Cloud tab chips, the customer panel's calls table, and the Concurrent Calls tab metric. */

test.describe('CPU usage of the bots', () => {
  test('Cloud tab: every instance chip shows its CPU, coloured by how busy it is', async ({ page }) => {
    await start(page);
    await goTab(page, 'Cloud');
    await page.route('**/api/bots/check**', async (route) => {
      const json = await (await page.request.get('/api/bots')).json();
      const started = json.instances.filter((i: { status: string }) => i.status === 'Started');
      const set = (n: number, cpu: number | null) => Object.assign(started[n], { cpuPct: cpu, cpuAvgPct: cpu, cpuPeakPct: cpu === null ? null : cpu + 5, cpuAt: new Date().toISOString() });
      set(0, 4.5);
      set(1, 75);
      set(2, 95);
      set(3, null);
      await route.fulfill({ json });
    });
    const btn = page.locator('.btn-accent');
    await expect(btn).toHaveText(/Check all bots/);
    await btn.click();
    await expect(btn).toHaveText(/Check all bots/, { timeout: 30_000 });

    await expect(page.locator('.cpu-tag.cpu-ok', { hasText: '4.5%' }).first()).toBeAttached();
    await expect(page.locator('.cpu-tag.cpu-warn', { hasText: '75%' }).first()).toBeAttached();
    await expect(page.locator('.cpu-tag.cpu-bad', { hasText: '95%' }).first()).toBeAttached();
    // an instance with no reading shows no CPU tag at all (never 0%)
    const noReading = page.locator('.chip', { hasText: 'IN_' }).filter({ hasNot: page.locator('.cpu-tag') });
    expect(await noReading.count()).toBeGreaterThan(0);
    // the bot row of the 95% instance carries its busiest CPU
    await expect(page.locator('.chip.cpu-chip.cpu-bad').first()).toContainText('CPU 95%');
  });

  test('Cloud tab: a "High CPU" card counts the instances at 90% or more, lists them, and filters on click', async ({ page }) => {
    await start(page);
    await goTab(page, 'Cloud');
    await page.route('**/api/bots/check**', async (route) => {
      const json = await (await page.request.get('/api/bots')).json();
      // every instance Started, so the attention list holds only the busy bots (the live fleet has dozens that are down)
      for (const i of json.instances) Object.assign(i, { status: 'Started', cpuPct: 5, cpuAvgPct: 5, cpuPeakPct: 8, cpuAt: new Date().toISOString() });
      const started = json.instances.filter((i: { status: string }) => i.status === 'Started');
      Object.assign(started[0], { cpuPct: 96, cpuAvgPct: 80, cpuPeakPct: 99 });
      Object.assign(started[1], { cpuPct: 91, cpuAvgPct: 60, cpuPeakPct: 93 });
      Object.assign(started[2], { cpuPct: 89 }); // just under: not counted
      await route.fulfill({ json });
    });
    const btn = page.locator('.btn-accent');
    await btn.click();
    await expect(btn).toHaveText(/Check all bots/, { timeout: 30_000 });

    const card = page.locator('.metric', { hasText: 'High CPU' });
    await expect(card).toContainText('2');
    const panel = page.locator('.panel', { hasText: 'CPU at 90% or more' });
    await expect(panel.locator('tbody tr')).toHaveCount(2);
    await expect(panel.locator('tbody tr').first()).toContainText('96%'); // worst first
    await expect(page.locator('.att-pills', { hasText: 'high CPU' }).first()).toBeVisible();

    await card.click();
    await expect(page.locator('.banner-warm', { hasText: 'instances with CPU at 90% or more' })).toBeVisible();
    await expect(page.locator('.chip .cpu-tag.cpu-bad')).toHaveCount(2);
  });

  test('customer panel: the calls table has a CPU column and a busiest-bot CPU figure', async ({ page }) => {
    const at = new Date(Date.now() - 60_000).toISOString();
    await page.route(/\/api\/calls\//, (route) =>
      route.fulfill({
        json: {
          subscriptionId: 'sub',
          hours: 1,
          generatedAt: new Date().toISOString(),
          groups: [
            {
              name: 'botAppInsightsaaa',
              resourceGroup: 'xyzprdntx-uaen-grp-rec-01',
              calls: 20,
              peak: 41,
              load: 55.5,
              cpu: 92.4,
              lastSeen: at,
              series: [{ t: 'a', v: 5 }, { t: 'b', v: 41 }],
              instances: [
                { instance: 'MicrosoftTeams.RecordingService_IN_0', calls: 12, gross: 14, load: 41.2, peak: 30, avg: 10.3, lastSeen: at, cpu: 92.4, cpuPeak: 97.1 },
                { instance: 'MicrosoftTeams.RecordingService_IN_1', calls: 8, gross: null, load: 5, peak: 25, avg: 7, lastSeen: at, cpu: 3.2, cpuPeak: 3.2 },
                { instance: 'MicrosoftTeams.RecordingService_IN_2', calls: 0, gross: null, load: 0, peak: 1, avg: 0, lastSeen: at, cpu: null, cpuPeak: null },
              ],
            },
          ],
        },
      }),
    );
    await start(page);
    await customerRows(page).first().dblclick();
    const sec = page.locator('section[aria-label="Concurrent calls"]');
    await sec.getByRole('button', { name: 'Check concurrent calls' }).click();
    await expect(sec.locator('.cc-group')).toHaveCount(1);
    await expect(sec.locator('.cc-stat', { hasText: 'Busiest bot CPU' })).toContainText('92%');
    await expect(sec.locator('.cc-nums b.cpu-warn, .cc-nums b.cpu-bad')).toHaveText('92%');
    await expect(sec.locator('th', { hasText: 'CPU' })).toBeVisible();
    const rows = sec.locator('.cc-inst tbody tr');
    await expect(rows.nth(0).locator('td').nth(5)).toContainText('92%');
    await expect(rows.nth(0).locator('td').nth(5)).toContainText('97%'); // the peak next to it
    await expect(rows.nth(0).locator('td.cpu-bad')).toHaveCount(1);
    await expect(rows.nth(1).locator('td').nth(5)).toHaveText('3.2%');
    await expect(rows.nth(2).locator('td').nth(5)).toHaveText('–'); // no reading is a dash, not 0%
  });

  test('Concurrent Calls tab: CPU usage is a metric; picking it asks for metric=cpu and shows percentages', async ({ page }) => {
    const calls: string[] = [];
    const times = Array.from({ length: 12 }, (_, i) => new Date(Date.now() - 60 * 60_000 + i * 5 * 60_000).toISOString());
    await page.route(/\/api\/calls\//, (route) => {
      const u = new URL(route.request().url());
      calls.push(u.searchParams.get('metric') ?? '');
      const instances = ['MicrosoftTeams.RecordingService_IN_0', 'MicrosoftTeams.RecordingService_IN_1'];
      const cells: [number, number, number][] = [];
      instances.forEach((_, ii) => times.forEach((_t, ti) => cells.push([ti, ii, ii === 0 ? 40 + (ti % 3) : 3])));
      return route.fulfill({
        json: {
          subscriptionId: u.searchParams.get('subscriptionId'),
          hours: Number(u.searchParams.get('hours')),
          bin: 5,
          metric: u.searchParams.get('metric'),
          agg: u.searchParams.get('agg'),
          generatedAt: new Date().toISOString(),
          groups: [{ name: 'xyzprdntx-uaen-cs-bot-01', resourceGroup: 'xyzprdntx-uaen-grp-rec-01', instances, lastSeen: instances.map(() => new Date(Date.now() - 60_000).toISOString()), times, cells }],
        },
      });
    });
    await start(page);
    await page.locator('.side-item', { hasText: 'Calls' }).first().click();
    await page.locator('.cv-pick-btn').click();
    await page.getByRole('listbox', { name: 'Customers' }).locator('label').first().click();
    await page.keyboard.press('Escape');
    await expect(page.getByLabel('Metric').locator('option', { hasText: 'CPU usage' })).toHaveCount(1);
    await page.getByLabel('Metric').selectOption('cpu');
    await page.getByRole('button', { name: /Load/ }).click();
    await expect(page.locator('.cv-kpi').first()).toBeVisible();
    expect(calls).toEqual(['cpu']);
    await expect(page.locator('.cv-kpi').first()).toContainText('%');
    await expect(page.locator('.cv-kpi', { hasText: 'Peak' })).toContainText('42%');
  });
});

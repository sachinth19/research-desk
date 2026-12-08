const { _electron: electron } = require('/opt/npm-tools/node_modules/playwright');
const fs = require('fs');
(async () => {
  const app = await electron.launch({ executablePath: '/home/claude/research-desk/node_modules/electron/dist/electron', args: ['.', '--no-sandbox'], cwd: '/home/claude/research-desk' });
  const page = await app.firstWindow();
  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push('PAGEERROR ' + e.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(1200);
  await page.screenshot({ path: '/tmp/rdtest/1-home.png' });
  await page.click('.card:not(.add):not(.missing)');
  await page.waitForTimeout(1200);
  // expand folders
  await page.click('.trow:has-text("data")');
  await page.click('.trow:has-text("dofiles")');
  await page.waitForTimeout(300);
  // drag a file into editor
  await page.dragTo ? null : null;
  await page.locator('.trow:has-text("model1.do")').dragTo(page.locator('#editor p').first());
  await page.waitForTimeout(500);
  // add log note
  await page.fill('#logNote', 'Ran model 1 to step 600, results saved');
  await page.press('#logNote', 'Enter');
  // new file appears
  fs.writeFileSync('/tmp/rdtest/proj/output/model1_bootstrap.dta', 'new');
  fs.appendFileSync('/tmp/rdtest/proj/logs/model1_run.smcl', 'more');
  await page.waitForTimeout(3500);
  // table via toolbar
  await page.click('#editor h2');
  await page.click('.tbtn[data-cmd=table]');
  await page.hover('.tgrid div:nth-child(11)');
  await page.click('.tgrid div:nth-child(11)');
  await page.waitForTimeout(500);
  await page.screenshot({ path: '/tmp/rdtest/2-workspace.png' });
  const chips = await page.$$eval('#editor .file-link', els => els.map(e => e.dataset.path));
  const log = await page.$$eval('.li', els => els.map(e => e.innerText.replace(/\n/g,' | ')));
  console.log('chips', chips); console.log('log', log.slice(0,10));
  await page.waitForTimeout(1200);
  // new page modal
  await page.click('#newPageBtn');
  await page.fill('.modal input', 'Model 2 — fixed effects');
  await page.click('.modal .btn.primary');
  await page.waitForTimeout(800);
  await page.screenshot({ path: '/tmp/rdtest/3-newpage.png' });
  // dark mode
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForTimeout(300);
  await page.screenshot({ path: '/tmp/rdtest/4-dark.png' });
  // back home
  await page.click('#backBtn');
  await page.waitForTimeout(1000);
  await page.screenshot({ path: '/tmp/rdtest/5-home-dark.png' });
  console.log('errors', errors);
  const pages = fs.readdirSync('/tmp/rdtest/proj/.researchdesk/pages');
  console.log('pages', pages);
  console.log(fs.readFileSync('/tmp/rdtest/proj/.researchdesk/activity.jsonl','utf8'));
  await app.close();
})().catch(e => { console.error(e); process.exit(1); });

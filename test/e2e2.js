const { _electron: electron } = require('/opt/npm-tools/node_modules/playwright');
const fs = require('fs');
const shot = (p, n) => p.screenshot({ path: `/tmp/rdtest/v2-${n}.png` });
(async () => {
  const app = await electron.launch({ executablePath: __dirname + '/../node_modules/electron/dist/electron', args: ['.', '--no-sandbox'], cwd: __dirname + '/..' });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', e => errors.push('PAGEERROR ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.setViewportSize({ width: 1440, height: 900 });
  // mock save dialog for exports
  await app.evaluate(({ dialog }) => { dialog.showSaveDialog = async (_w, o) => ({ canceled: false, filePath: o.defaultPath.replace(/\/[^/]*$/, '') + '/exports-test-' + o.defaultPath.split('/').pop() }); });
  await page.waitForTimeout(800);
  await page.click('.card:not(.add):not(.missing)');
  await page.waitForTimeout(1200);

  // new folder via background context menu
  await page.click('#tree', { button: 'right', position: { x: 100, y: 330 } });
  await page.click('.ctx-item:has-text("New Folder")');
  await page.fill('.modal input', 'archive');
  await page.press('.modal input', 'Enter');
  await page.waitForTimeout(700);
  // rename model2_fe.do
  await page.click('.trow:has-text("dofiles")');
  await page.click('.trow:has-text("model2_fe.do")', { button: 'right' });
  await page.click('.ctx-item:has-text("Rename")');
  await page.fill('.modal input', 'model2_fixed_effects.do');
  await page.press('.modal input', 'Enter');
  await page.waitForTimeout(700);
  // drag notes.pdf into archive folder
  await page.locator('.trow:has-text("notes.pdf")').dragTo(page.locator('.trow:has-text("archive")'));
  await page.waitForTimeout(900);
  // duplicate draft
  await page.click('.trow:has-text("draft_chapter2.docx")', { button: 'right' });
  await page.click('.ctx-item:has-text("Duplicate")');
  await page.waitForTimeout(800);
  // import from outside via main api (simulate Finder drop)
  await page.evaluate(() => window.rd); 
  // tag a file
  await page.click('.trow:has-text("panel_clean.dta")', { button: 'right' }).catch(async () => { await page.click('.trow:has-text("data")'); await page.click('.trow:has-text("panel_clean.dta")', { button: 'right' }); });
  await page.click('.ctx-item:has-text("Tags")');
  await page.click('.tag-row:has-text("final")');
  await page.click('.tag-row:has-text("cleaned")');
  await page.click('.modal .btn.primary');
  await page.waitForTimeout(600);
  // edit do-file twice for versions
  fs.appendFileSync('/tmp/rdtest/proj/dofiles/model1.do', 'reg wage educ exper\n');
  await page.waitForTimeout(2600);
  fs.writeFileSync('/tmp/rdtest/proj/dofiles/model1.do', 'use data/survey_2024.dta\n* robust SEs\nreg wage educ exper, robust\nest store m1\n');
  await page.waitForTimeout(2600);
  // multi-select + trash
  await page.click('.trow:has-text("model1_run.smcl")').catch(async () => { await page.click('.trow:has-text("logs")'); await page.click('.trow:has-text("model1_run.smcl")'); });
  await shot(page, '1-tree');
  // trash
  await page.click('.trow:has-text("draft_chapter2 copy.docx")', { button: 'right' });
  await page.click('.ctx-item:has-text("Move to Trash")');
  await page.click('.modal .btn.danger');
  await page.waitForTimeout(1200);
  // version history
  await page.click('.trow:has-text("model1.do")', { button: 'right' });
  await page.click('.ctx-item:has-text("Version History")');
  await page.waitForTimeout(800);
  await shot(page, '2-history');
  await page.click('.modal .btn.primary');
  // search
  await page.click('#searchBtn');
  await page.fill('.modal input', 'model');
  await page.waitForTimeout(700);
  await shot(page, '3-search');
  await page.keyboard.press('Escape');
  // export pdf + docx
  await page.click('#exportBtn'); await page.click('.ctx-item:has-text("PDF")'); await page.waitForTimeout(2500);
  await page.click('#exportBtn'); await page.click('.ctx-item:has-text("Word")'); await page.waitForTimeout(2500);
  // summary
  await page.click('.prow.special');
  await page.waitForTimeout(1000);
  await shot(page, '4-summary');
  await page.click('.sum-bar .btn:has-text("Export PDF")'); await page.waitForTimeout(2500);
  await page.click('.sum-bar .btn.primary'); await page.waitForTimeout(600);
  await shot(page, '5-back');
  console.log('errors', errors);
  console.log('tree', JSON.stringify(require('child_process').execSync('cd /tmp/rdtest/proj && find . -not -path "./.researchdesk*" | sort').toString()));
  console.log(fs.readFileSync('/tmp/rdtest/proj/.researchdesk/activity.jsonl', 'utf8'));
  console.log(fs.readFileSync('/tmp/rdtest/proj/.researchdesk/tags.json', 'utf8'));
  console.log(JSON.stringify(JSON.parse(fs.readFileSync('/tmp/rdtest/proj/.researchdesk/versions/index.json','utf8'))['dofiles/model1.do'].versions.length));
  await app.close();
})().catch(e => { console.error(e); process.exit(1); });

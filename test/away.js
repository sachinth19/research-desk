const { _electron: electron } = require('/opt/npm-tools/node_modules/playwright');
const fs = require('fs');
const L = (o) => electron.launch({ executablePath: __dirname + '/../node_modules/electron/dist/electron', args: ['.', '--no-sandbox'], cwd: __dirname + '/..' });
(async () => {
  let app = await L(); let page = await app.firstWindow(); await page.waitForTimeout(800);
  await page.click('.card:not(.add):not(.missing)'); await page.waitForTimeout(800);
  await page.click('#editor h1'); await page.keyboard.press('End'); await page.keyboard.type(' (edited)');
  await page.waitForTimeout(1200);
  await app.close();
  fs.writeFileSync('/tmp/rdtest/proj/output/model2_results.dta', 'stata wrote this');
  fs.renameSync('/tmp/rdtest/proj/notes.pdf', '/tmp/rdtest/proj/data/notes.pdf');
  app = await L(); page = await app.firstWindow(); await page.waitForTimeout(800);
  await page.screenshot({ path: '/tmp/rdtest/6-home-after.png' });
  await page.click('.card:not(.add):not(.missing)'); await page.waitForTimeout(1000);
  console.log(await page.$$eval('.li', els => els.slice(0,6).map(e => e.innerText.replace(/\n/g,' | '))));
  console.log('h1:', await page.$eval('#editor h1', e => e.textContent));
  await page.screenshot({ path: '/tmp/rdtest/7-away.png' });
  await app.close();
})().catch(e => { console.error(e); process.exit(1); });

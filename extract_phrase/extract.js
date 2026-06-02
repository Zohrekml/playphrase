/*
 * Common-phrase extractor for playphrase.me  (mobile "Common Phrases" view)
 *
 * Flow when you run `node extract.js`:
 *   1. A real Chrome window opens on playphrase.me.
 *   2. YOU open the "Common Phrases" view and set the Level + Emotion filters
 *      yourself, then press ENTER in the terminal.
 *   3. The script reads back the selected Level, Emotion and total count
 *      ("/ N") from the page and shows them so you can finalize.
 *   4. You type "ok". It paginates through every page with the Next button,
 *      collects each card, builds the playphrase search URL for it, and APPENDS
 *      the result to phrases.json (previous entries are kept). Each saved item
 *      is { phrase, url, level, emotion }. If that exact (level, emotion) pair
 *      is already in the file, it does nothing.
 *
 * Pagination is driven by the bottom "Next" button. Each card carries a global
 * index (1, 2, ... 233); we wait for that index to advance before reading a
 * page, which guarantees clean pages with no duplicates and no missed items.
 *
 * The site blocks automated browsers, so we use real Chrome (channel: 'chrome')
 * and hide navigator.webdriver.
 */

const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const SEARCH_URL = 'https://www.playphrase.me/#/search?language=en';
const OUT_FILE = path.join(__dirname, 'phrases.json');

const PER_PAGE = 20;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Build the playphrase search URL from a phrase:
//   lowercase; drop . , ? ! ; : " (apostrophes/hyphens kept); spaces -> "+".
function phraseToUrl(phrase) {
  const slug = String(phrase)
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[.,!?;:"]/g, '')
    .trim()
    .split(/\s+/)
    .join('+');
  return `https://www.playphrase.me/#/search?q=${slug}&language=en`;
}

function ask(rl, q) {
  return new Promise((res) => rl.question(q, (a) => res(a.trim())));
}

function loadJson() {
  try {
    const raw = fs.readFileSync(OUT_FILE, 'utf8').trim();
    if (!raw) return [];
    const data = JSON.parse(raw);
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function saveJson(arr) {
  fs.writeFileSync(OUT_FILE, JSON.stringify(arr, null, 2) + '\n', 'utf8');
}

(async () => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

  console.log('Launching Chrome...');
  const browser = await chromium.launch({ headless: false, channel: 'chrome' });
  const context = await browser.newContext({ viewport: { width: 430, height: 900 } });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
  });
  const page = await context.newPage();

  try {
    await page.goto(SEARCH_URL, { waitUntil: 'domcontentloaded' });

    // you set the filters, then press ENTER
    await ask(
      rl,
      '\n>>> Open the "Common Phrases" view, set Level + Emotion yourself, then press ENTER... '
    );

    await page.waitForSelector('.common-phrases-container select.language-level-select', {
      timeout: 60000,
    });

    // read filters + total back from the page
    const f = await readFilters(page);
    const level = !f.to || f.from === f.to ? f.from : `${f.from} - ${f.to}`;
    const emotionKey = f.emotionValue || 'any';

    const existing = loadJson();
    const already = existing.filter((p) => p.level === level && p.emotion === emotionKey);

    console.log('\n----------------------------------------');
    console.log(`Level   : ${level}`);
    console.log(`Emotion : ${emotionKey}${f.emotionLabel ? ' (' + f.emotionLabel + ')' : ''}`);
    console.log(`Total   : ${f.total ?? 'unknown'}`);
    if (already.length > 0) {
      console.log(`Note    : ${already.length} phrases for this combo are ALREADY in the file.`);
    }
    console.log('----------------------------------------');

    if (already.length > 0) {
      console.log('This (level, emotion) pair already exists. Nothing to do.');
      return;
    }

    const ok = (await ask(rl, 'Type "ok" to extract & save, anything else to cancel: ')).toLowerCase();
    if (ok !== 'ok') {
      console.log('Cancelled. Nothing saved.');
      return;
    }

    const texts = await collectAll(page, f.total);
    console.log(`\nCollected ${texts.length} unique phrases.`);

    const records = texts.map((text) => ({
      phrase: text,
      url: phraseToUrl(text),
      level,
      emotion: emotionKey,
    }));
    const merged = existing.concat(records);
    saveJson(merged);
    console.log(
      `Saved. Added ${records.length} new phrases (file total: ${merged.length}) -> ${OUT_FILE}`
    );
  } catch (err) {
    console.error('\nError:', err.message);
  } finally {
    rl.close();
    await browser.close();
  }
})();

// -------------------- page helpers --------------------

async function readFilters(page) {
  return page.evaluate(() => {
    const root = document.querySelector('.common-phrases-container') || document;

    const lvls = Array.from(root.querySelectorAll('select.language-level-select'));
    const from = lvls[0] ? lvls[0].value : null;
    const to = lvls[1] ? lvls[1].value : from;

    const selects = Array.from(root.querySelectorAll('select'));
    const emo = selects.find((s) => Array.from(s.options).some((o) => o.value === 'friendly'));
    const emotionValue = emo ? emo.value : '';
    const emotionLabel =
      emo && emo.options[emo.selectedIndex] ? emo.options[emo.selectedIndex].textContent.trim() : '';

    let total = null;
    for (const s of Array.from(root.querySelectorAll('span.current-page'))) {
      const m = (s.textContent || '').match(/\/\s*(\d+)/);
      if (m) {
        total = parseInt(m[1], 10);
        break;
      }
    }
    return { from, to, emotionValue, emotionLabel, total };
  });
}

// Returns [{ idx, text }] for the cards currently shown (idx = global number).
async function extractCurrentPage(page) {
  return page.evaluate(() => {
    const out = [];
    document
      .querySelectorAll('.common-phrases-container .one-common-phrase-container')
      .forEach((c) => {
        const idxEl = c.querySelector('.index');
        const txtEl = c.querySelector('.common-phrase .text');
        const m = idxEl ? (idxEl.textContent || '').match(/(\d+)/) : null;
        const idx = m ? parseInt(m[1], 10) : null;
        const text = txtEl ? (txtEl.textContent || '').trim() : '';
        if (text) out.push({ idx, text });
      });
    return out;
  });
}

async function firstIndex(page) {
  return page.evaluate(() => {
    const el = document.querySelector(
      '.common-phrases-container .one-common-phrase-container .index'
    );
    if (!el) return null;
    const m = (el.textContent || '').match(/(\d+)/);
    return m ? parseInt(m[1], 10) : null;
  });
}

// Click the bottom "Next" button via JS (avoids Playwright's slow actionability
// wait, which can hang for ~30s on this SPA).
async function clickNext(page) {
  return page.evaluate(() => {
    const btn = document.querySelector('.common-phrases-container button.next-button');
    if (!btn || btn.offsetParent === null) return false;
    btn.click();
    return true;
  });
}

// Wait until the first card's global index moves past `prevFirst`.
async function waitIndexAdvance(page, prevFirst, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const fi = await firstIndex(page);
    if (fi != null && (prevFirst == null || fi > prevFirst)) return fi;
    await sleep(100);
  }
  return null;
}

async function collectAll(page, total) {
  const seen = new Set(); // by global index
  const all = []; // texts in order
  const totalPages = total ? Math.ceil(total / PER_PAGE) : Infinity;
  const maxGuard = (Number.isFinite(totalPages) ? totalPages : 5000) + 10;

  let pageNum = 1;
  while (pageNum <= maxGuard) {
    const cards = await extractCurrentPage(page);
    let added = 0;
    let lastIdx = null;
    for (const c of cards) {
      const key = c.idx != null ? 'i' + c.idx : 't' + c.text;
      lastIdx = c.idx != null ? c.idx : lastIdx;
      if (!seen.has(key)) {
        seen.add(key);
        all.push(c.text);
        added++;
      }
    }
    console.log(
      `  page ${pageNum}${Number.isFinite(totalPages) ? '/' + totalPages : ''}: ` +
        `+${added} (total ${all.length}${total ? '/' + total : ''})`
    );

    if (total && lastIdx != null && lastIdx >= total) break;
    if (total && all.length >= total) break;
    if (pageNum >= totalPages) break;

    const prevFirst = cards.length ? cards[0].idx : null;
    if (!(await clickNext(page))) {
      console.log('  (no Next button) stopping.');
      break;
    }
    if ((await waitIndexAdvance(page, prevFirst)) == null) {
      console.log('  (page did not advance) stopping.');
      break;
    }
    pageNum++;
  }
  return all;
}

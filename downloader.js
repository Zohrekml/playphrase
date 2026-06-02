const { chromium, devices } = require('playwright');
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const crypto = require('crypto');

const PHRASES_JSON = path.join(__dirname, 'phrases.json');
const VIDEOS_DIR = path.join(__dirname, 'videos');
const USER_DATA_DIR = path.join(__dirname, '.browser-data');
const COOKIES_DIR = path.join(__dirname, 'cookies');
const COOKIES_FILE = path.join(COOKIES_DIR, 'cookies.json');
const LOGIN_URL = 'https://www.playphrase.me/';
const RATE_LIMIT_DELAY_MS = 5000; // wait between downloads
const MAX_PER_PHRASE = 1;

function convertCookies(raw) {
  return raw.map((c) => {
    const out = {
      name: c.name,
      value: c.value,
      path: c.path || '/',
      httpOnly: !!c.httpOnly,
      secure: !!c.secure,
    };
    // domain vs url: prefer domain if available
    if (c.domain) out.domain = c.domain;
    else if (c.url) out.url = c.url;
    if (typeof c.expirationDate === 'number') out.expires = Math.floor(c.expirationDate);
    else if (typeof c.expires === 'number') out.expires = Math.floor(c.expires);
    const ss = String(c.sameSite || '').toLowerCase();
    if (ss === 'lax') out.sameSite = 'Lax';
    else if (ss === 'strict') out.sameSite = 'Strict';
    else if (ss === 'no_restriction' || ss === 'none') out.sameSite = 'None';
    return out;
  });
}

// Decrypts Cookie-Laboratory (hotcleaner) encrypted export.
// Algorithm: AES-256-GCM, PBKDF2-SHA256 (1024 iterations), salt = password+password,
// blob layout: base64(IV[12] || ciphertext || tag[16]).
function decryptCookieLab(blob, password) {
  const data = Buffer.from(blob.data, 'base64');
  const iv = data.subarray(0, 12);
  const tag = data.subarray(data.length - 16);
  const ct = data.subarray(12, data.length - 16);
  const salt = Buffer.from(password + password, 'utf8');
  const key = crypto.pbkdf2Sync(password, salt, 1024, 32, 'sha256');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ct), decipher.final()]);
  return JSON.parse(plain.toString('utf8'));
}

function isEncryptedCookieFile(parsed) {
  return parsed && typeof parsed === 'object' && typeof parsed.data === 'string'
    && typeof parsed.url === 'string' && parsed.url.includes('cookie');
}

function findEncryptedCookieFiles() {
  const out = [];
  if (!fs.existsSync(COOKIES_DIR)) return out;
  for (const name of fs.readdirSync(COOKIES_DIR)) {
    if (!name.endsWith('.json')) continue;
    const full = path.join(COOKIES_DIR, name);
    if (full === COOKIES_FILE) continue; // that's the plain (unencrypted) export
    try {
      const parsed = JSON.parse(fs.readFileSync(full, 'utf-8'));
      if (isEncryptedCookieFile(parsed)) out.push({ name, full, parsed });
    } catch {}
  }
  return out;
}

async function loadCookiesIfPresent(context) {
  let total = 0;

  // 1) Plain cookies.json (if user exported unencrypted)
  if (fs.existsSync(COOKIES_FILE)) {
    try {
      const raw = JSON.parse(fs.readFileSync(COOKIES_FILE, 'utf-8'));
      const list = Array.isArray(raw) ? raw : raw.cookies || [];
      const cookies = convertCookies(list);
      await context.addCookies(cookies);
      console.log(`✓ Imported ${cookies.length} cookies from cookies.json`);
      total += cookies.length;
    } catch (e) {
      console.log(`✗ Failed to load cookies.json: ${e.message}`);
    }
  }

  // 2) Encrypted Cookie-Laboratory exports
  const encrypted = findEncryptedCookieFiles();
  if (encrypted.length > 0) {
    let password = process.env.COOKIE_PASSWORD;
    if (!password) {
      password = await waitForInput(
        `\nFound ${encrypted.length} encrypted cookie file(s): ${encrypted.map(f => f.name).join(', ')}\nEnter password to decrypt: `
      );
    }
    for (const f of encrypted) {
      try {
        const list = decryptCookieLab(f.parsed, password);
        const cookies = convertCookies(Array.isArray(list) ? list : list.cookies || []);
        await context.addCookies(cookies);
        console.log(`✓ Imported ${cookies.length} cookies from ${f.name}`);
        total += cookies.length;
      } catch (e) {
        console.log(`✗ Failed to decrypt ${f.name}: ${e.message}`);
      }
    }
  }

  if (total === 0) {
    console.log('No cookies imported — you will need to log in manually.');
    return false;
  }
  return true;
}

function waitForInput(prompt) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(prompt, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

function waitForEnter(prompt) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(prompt, () => {
      rl.close();
      resolve();
    });
  });
}

let stopRequested = false;

function requestStop(reason) {
  if (stopRequested) {
    console.log('\n[FORCE STOP] Exiting immediately.');
    process.exit(1);
  }
  stopRequested = true;
  console.log(`\n[STOP REQUESTED via ${reason}] — will exit after the current download finishes. Press again to force-exit.`);
}

function attachStopListeners() {
  process.on('SIGINT', () => requestStop('Ctrl+C'));
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (key) => {
      if (key === 'q' || key === 'Q') requestStop("'q' key");
      else if (key === '') requestStop('Ctrl+C');
    });
  }
}

async function interruptibleWait(page, totalMs) {
  const step = 500;
  let waited = 0;
  while (waited < totalMs && !stopRequested) {
    const chunk = Math.min(step, totalMs - waited);
    await page.waitForTimeout(chunk);
    waited += chunk;
  }
}

function sanitizeFilename(text) {
  return text
    .replace(/[<>:"/\\|?*\n\r\t]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '') // Windows doesn't allow trailing dots or spaces
    .slice(0, 100);
}

function createInfoFile(folderPath, folderOriginalText, videoEntries) {
  // videoEntries: array of { id, filename, originalText, translatedText }
  const lines = [
    `Folder: ${folderOriginalText}`,
    '',
    'Videos:',
    ...videoEntries.map(e => {
      const parts = [
        `  #${e.id}`,
        `    File: ${e.filename}`,
        `    EN: "${e.originalText}"`,
      ];
      if (e.translatedText) parts.push(`    FA: "${e.translatedText}"`);
      return parts.join('\n');
    }),
  ];
  fs.writeFileSync(path.join(folderPath, 'info.txt'), lines.join('\n'), 'utf-8');
}

function buildPosUrl(baseUrl, pos) {
  const stripped = baseUrl.replace(/&pos=\d+/, '');
  return stripped.replace('&language=en', `&pos=${pos}&language=en`);
}

async function dismissModal(page) {
  const maybeBtn = page.locator('text=Maybe later').first();
  if (await maybeBtn.isVisible({ timeout: 500 }).catch(() => false)) {
    await maybeBtn.click();
    await page.waitForTimeout(500);
  }
}

async function main() {
  const phrases = JSON.parse(fs.readFileSync(PHRASES_JSON, 'utf-8'));
  fs.mkdirSync(VIDEOS_DIR, { recursive: true });

  const iPhone = devices['iPhone 13'];
  fs.mkdirSync(USER_DATA_DIR, { recursive: true });
  const context = await chromium.launchPersistentContext(USER_DATA_DIR, {
    headless: false,
    slowMo: 400,
    args: ['--disable-blink-features=AutomationControlled'],
    ...iPhone,
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1',
    acceptDownloads: true,
  });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
  });

  const page = context.pages()[0] || (await context.newPage());

  // Import cookies from cookies.json if present (bypasses Google SSO / Cloudflare).
  const hadCookies = await loadCookiesIfPresent(context);

  // Open the site for the user to verify the session worked.
  console.log(`\nOpening ${LOGIN_URL} — please verify you are logged in.`);
  await page.goto(LOGIN_URL, { timeout: 60000 }).catch((e) => {
    console.log(`  (initial navigation warning: ${e.message.slice(0, 120)})`);
  });
  if (!hadCookies) {
    console.log('  → Log in via Google SSO manually in the browser.');
  }
  console.log("\n  → IMPORTANT: in the top-right of the page, set UI language to FA (Persian).");
  console.log("    Persian translations are captured only when UI is in FA mode.");
  console.log("    (You only need to do this once; it persists in .browser-data/.)");
  await waitForEnter('\n>>> Press ENTER here once you are logged in AND UI is FA to start downloading... ');
  console.log("Starting downloads... (press 'q' or Ctrl+C at any time to stop gracefully)\n");
  attachStopListeners();

  for (let idx = 0; idx < phrases.length; idx++) {
    if (stopRequested) break;
    const item = phrases[idx];

    if (item.status === 'done') {
      console.log(`[${idx + 1}/${phrases.length}] SKIP: ${item.phrase.slice(0, 50)}`);
      continue;
    }

    console.log(`\n[${idx + 1}/${phrases.length}] → ${item.phrase.slice(0, 60)}`);

    const folderName = sanitizeFilename(item.phrase);
    const level = (item.level || 'uncategorized').toLowerCase();
    const emotion = (item.emotion || 'uncategorized').toLowerCase();
    const categoryDir = path.join(VIDEOS_DIR, `${level}-${emotion}`);
    const folderPath = path.join(categoryDir, folderName);

    let downloaded = 0;
    const errors = [];
    // Resume state: pre-populate from previous partial run so ids continue, not restart.
    const videoEntries = Array.isArray(item.entries) ? [...item.entries] : [];
    let nextId = videoEntries.length > 0
      ? Math.max(...videoEntries.map(e => e.id)) + 1
      : 1;
    const startPos = (typeof item.lastPos === 'number' ? item.lastPos : 0) + 1;
    if (videoEntries.length > 0) {
      console.log(`  ↻ Resuming: ${videoEntries.length} existing entries, next id=${nextId}, starting at pos=${startPos}`);
    }

    for (let pos = startPos; ; pos++) {
      if (stopRequested) break;
      try {
        const posUrl = buildPosUrl(item.url, pos);
        console.log(`  [pos=${pos}] Navigating...`);

        await page.goto(posUrl, { timeout: 30000 });
        await page.waitForLoadState('networkidle');
        await page.waitForTimeout(2500);
        await dismissModal(page);

        // Check video loaded
        const currentPhrase = page.locator('.one-phrase.current').first();
        const hasVideo = await currentPhrase.isVisible({ timeout: 5000 }).catch(() => false);
        if (!hasVideo) {
          console.log(`  [pos=${pos}] No video found, stopping.`);
          break;
        }

        // Read total available count from the badge ".movie-overlay-phrase-counter-label".
        // FA text: "۷ عبارت پیدا شد"   |   EN text: "7 phrases found"
        if (typeof item.totalCount !== 'number') {
          const detected = await page.evaluate(() => {
            const el = document.querySelector('.movie-overlay-phrase-counter-label');
            if (!el) return null;
            const persianToEn = (s) => s.replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d));
            const t = persianToEn((el.innerText || el.textContent || '').trim());
            const m = t.match(/(\d+)/);
            return m ? parseInt(m[1], 10) : null;
          }).catch(() => null);
          if (detected) {
            item.totalCount = detected;
            console.log(`  ⓘ Total available: ${detected}${detected > MAX_PER_PHRASE ? ` (capped at ${MAX_PER_PHRASE})` : ''}`);
          } else {
            console.log(`  ⚠ Could not detect total count; will rely on "no video" to stop`);
          }
        }
        const effectiveLimit = typeof item.totalCount === 'number'
          ? Math.min(item.totalCount, MAX_PER_PHRASE)
          : MAX_PER_PHRASE;
        if (pos > effectiveLimit) {
          console.log(`  [pos=${pos}] Reached limit (${effectiveLimit}), stopping.`);
          break;
        }

        // Split innerText of the current phrase block into English / Persian lines.
        // The block usually contains the English phrase + (when UI is FA) the Persian translation.
        const { originalText, translatedText } = await page.evaluate(() => {
          const persianRe = /[؀-ۿ]/;
          const root = document.querySelector('.one-phrase.current');
          if (!root) return { originalText: '', translatedText: '' };
          const lines = (root.innerText || root.textContent || '')
            .split(/\n+/).map(l => l.trim()).filter(Boolean);
          const englishLines = lines.filter(l => !persianRe.test(l));
          const persianLines = lines.filter(l => persianRe.test(l));
          return {
            originalText: englishLines.join(' '),
            translatedText: persianLines.join(' '),
          };
        }).catch(() => ({ originalText: '', translatedText: '' }));
        console.log(`  [pos=${pos}] EN: "${originalText.slice(0, 60)}"`);
        if (translatedText) console.log(`  [pos=${pos}] FA: "${translatedText.slice(0, 60)}"`);

        // Open download panel
        const dlBtn = page.locator('.movie-overlay-top-side.right .menu-button');
        await dlBtn.waitFor({ state: 'visible', timeout: 10000 });
        await dlBtn.click();

        await page.waitForSelector('select[name="translate_lang"]', { timeout: 10000 });
        await page.waitForTimeout(600);

        // Set Persian
        await page.selectOption('select[name="translate_lang"]', 'fa');
        await page.waitForTimeout(400);

        // Start download
        const [download] = await Promise.all([
          page.waitForEvent('download', { timeout: 120000 }),
          page.click('button:has-text("Download Video")'),
        ]);

        fs.mkdirSync(folderPath, { recursive: true });
        const id = nextId++;
        const filename = `${sanitizeFilename(originalText)} [${id}].mp4`;
        await download.saveAs(path.join(folderPath, filename));
        console.log(`    ✓ Saved: ${filename}`);

        videoEntries.push({ id, filename, originalText, translatedText });
        downloaded++;

        // Persist progress immediately so a hard stop doesn't lose this entry.
        item.lastPos = pos;
        item.entries = videoEntries;
        item.status = 'partial';
        fs.writeFileSync(PHRASES_JSON, JSON.stringify(phrases, null, 2), 'utf-8');

        // Stop NOW if we're at the limit — skip both the wait and the next navigation.
        if (pos >= effectiveLimit) {
          console.log(`    ✓ Reached limit (${effectiveLimit}), moving on.`);
          break;
        }

        // Brief wait between downloads (interruptible)
        if (!stopRequested) {
          console.log(`    ⏳ Waiting ${RATE_LIMIT_DELAY_MS / 1000}s...`);
          await interruptibleWait(page, RATE_LIMIT_DELAY_MS);
        }

      } catch (err) {
        if (stopRequested) break;
        const msg = `pos=${pos}: ${err.message.slice(0, 150)}`;
        console.log(`  ✗ ${msg}`);
        errors.push(msg);
      }
    }

    // End-of-phrase handling
    if (videoEntries.length === 0) {
      // Nothing downloaded — clean up the folder if we ever created it
      if (fs.existsSync(folderPath)) {
        try { fs.rmdirSync(folderPath); } catch {}
      }
      if (stopRequested) {
        console.log(`  ⏹ Stopped before saving any video — leaving status untouched`);
      } else if (errors.length > 0) {
        item.status = 'error';
        item.errors = errors;
        console.log(`  ✗ Marked as error`);
        fs.writeFileSync(PHRASES_JSON, JSON.stringify(phrases, null, 2), 'utf-8');
      }
    } else {
      createInfoFile(folderPath, item.phrase, videoEntries);
      if (stopRequested) {
        item.status = 'partial';
        if (errors.length > 0) item.errors = errors; else delete item.errors;
        console.log(`  ⏹ Stopped after ${videoEntries.length} videos total (${downloaded} this run) — marked partial`);
      } else if (errors.length === 0) {
        item.status = 'done';
        delete item.errors;
        delete item.lastPos;
        delete item.entries;
        console.log(`  ✓ Marked as done (${videoEntries.length} videos)`);
      } else {
        item.status = 'partial';
        item.errors = errors;
        console.log(`  ~ Partial: ${downloaded} ok this run, ${errors.length} failed`);
      }
      fs.writeFileSync(PHRASES_JSON, JSON.stringify(phrases, null, 2), 'utf-8');
    }
  }

  if (stopRequested) {
    console.log('\n=== Stopped gracefully — progress saved. ===');
  }

  await context.close();
  console.log('\n=== Finished! ===');
}

main().catch(console.error);

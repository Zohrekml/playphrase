/*
 * Stage 1 -> Stage 2 handoff.
 *
 * Copies the extracted list (extract_phrase/phrases.json) to the project root
 * (./phrases.json) so the downloader can pick it up. The source is kept so the
 * extractor's append/dedup history stays intact.
 *
 * Usage:  node prepare.js   (or: npm run prepare)
 */

const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, 'extract_phrase', 'phrases.json');
const DEST = path.join(__dirname, 'phrases.json');

if (!fs.existsSync(SRC)) {
  console.error(`No extracted file found at ${SRC}\nRun "npm run extract" first.`);
  process.exit(1);
}

let count = '?';
try {
  const data = JSON.parse(fs.readFileSync(SRC, 'utf8'));
  if (Array.isArray(data)) count = data.length;
} catch {
  console.error(`${SRC} is not valid JSON.`);
  process.exit(1);
}

if (fs.existsSync(DEST)) {
  console.log(`Note: overwriting existing ${DEST} (any in-progress download status will be reset).`);
}

fs.copyFileSync(SRC, DEST);
console.log(`Copied ${count} phrases -> ${DEST}\nReady. Run "npm run download" next.`);

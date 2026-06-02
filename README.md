# PlayPhrase Pipeline

A two-stage toolkit built around [playphrase.me](https://www.playphrase.me):

1. **Extract** — pick a CEFR **Level** (A1–C2) and an **Emotion** in the site's
   *Common Phrases* view, and scrape every matching phrase into a `phrases.json`
   file. Each phrase also gets its playphrase search **URL**.
2. **Download** — read `phrases.json` and download the movie clip(s) for each
   phrase into the `videos/` folder, organized by `level-emotion`, with a
   Persian translation captured per clip.

You run the two stages **in order**: extract first, then download. The handoff
between them is manual — you copy the extracted `phrases.json` into the project
root so the downloader can find it (see [Workflow](#workflow)).

```
playphrase/
├─ extract_phrase/        # Stage 1 — the extractor
│  ├─ extract.js
│  └─ package.json
├─ prepare.js             # handoff: copies the extracted list to the root
├─ downloader.js          # Stage 2 — the downloader (reads ./phrases.json)
├─ phrases.json           # the download queue (created by "npm run prepare")
├─ cookies/               # login cookies
│  ├─ patreon.json        #   encrypted export (password: 1234)
│  └─ playphrase.json     #   encrypted export (password: 1234)
├─ videos/                # output clips (git-ignored)
├─ package.json
└─ README.md
```

Everything runs with **three commands**, in order:

```powershell
npm run extract     # 1. scrape phrases for a Level + Emotion
npm run prepare     # 2. copy the extracted list to the project root
npm run download    # 3. download the videos
```

---

## 1. Install everything from scratch

### 1.1 Install Node.js

The whole project runs on Node.js.

1. Go to <https://nodejs.org> and download the **LTS** installer for your OS
   (on Windows that's the `.msi`).
2. Run the installer and accept the defaults. Make sure the option
   *"Add to PATH"* stays checked.
3. Open a **new** terminal (PowerShell on Windows) and verify:

   ```powershell
   node -v
   npm -v
   ```

   Both should print a version number (Node 18+ is fine; this was built on
   Node 22).

### 1.2 Install Google Chrome

The **extractor** drives your real, system-installed Google Chrome (the site
blocks generic automation browsers). If you don't already have it, install it
from <https://www.google.com/chrome/>.

### 1.3 Get the project and install dependencies

1. Put the project folder somewhere convenient and open a terminal **in the
   project root** (the folder that contains `downloader.js` and this README).
2. Install the Node dependency (Playwright):

   ```powershell
   npm install
   ```

3. Download the browser engine the **downloader** uses (bundled Chromium):

   ```powershell
   npx playwright install chromium
   ```

   > The extractor uses your system Chrome (step 1.2); the downloader uses this
   > bundled Chromium. Installing both covers the whole pipeline.

That's the entire setup. You only do this once.

---

## 2. Stage 1 — Extract phrases

From the project root:

```powershell
npm run extract
```

(or `node extract_phrase/extract.js`)

What happens:

1. A Chrome window opens on the playphrase search page.
2. **You** open the **Common Phrases** view and set the **Level** and
   **Emotion** filters yourself, right there in the page.
3. Switch back to the terminal and press **ENTER**.
4. The script reads your selected Level, Emotion, and the **total count** the
   site reports, and prints them so you can confirm, e.g.:

   ```
   ----------------------------------------
   Level   : A1
   Emotion : friendly (Friendly (5582))
   Total   : 233
   ----------------------------------------
   Type "ok" to extract & save, anything else to cancel:
   ```

5. Type **`ok`**. The script pages through all results (20 per page) and writes
   them to `extract_phrase/phrases.json`. Each item looks like:

   ```json
   {
     "phrase": "I'm so pleased to meet you.",
     "url": "https://www.playphrase.me/#/search?q=i'm+so+pleased+to+meet+you&language=en",
     "level": "A1",
     "emotion": "friendly"
   }
   ```

### Re-running and appending

- The output file is **append-only across different filters**. If you run it
  again with a **new** Level/Emotion pair, the new phrases are added to the end
  and your previous ones are kept.
- If you run it again with a Level/Emotion pair that is **already in the file**,
  it reports that and does nothing (no duplicates).

So you can build one combined `phrases.json` by running the extractor several
times with different filters.

---

## 3. Stage 2 — Download videos

### 3.1 Move the queue into place

The downloader reads `phrases.json` **from the project root**. After extracting,
run:

```powershell
npm run prepare
```

This copies `extract_phrase/phrases.json` to `./phrases.json` (the extractor's
copy is kept, so its append/dedup history stays intact). Extract as much as you
want first; run `prepare` when you're ready to download.

### 3.2 Log-in cookies (password: `1234`)

The downloader needs a logged-in playphrase session. Encrypted cookie exports
are included in the `cookies/` folder (`cookies/patreon.json`,
`cookies/playphrase.json`); their decryption password is **`1234`**.

You can provide the password in either way:

- Set it as an environment variable before running (recommended):

  ```powershell
  $env:COOKIE_PASSWORD = "1234"
  ```

- Or just run the downloader and type `1234` when it prompts
  *"Enter password to decrypt:"*.

### 3.3 Run the downloader

```powershell
npm run download
```

(or `node downloader.js`)

What happens:

1. A browser window opens at playphrase.me and the cookies are loaded.
2. Verify you appear **logged in**. In the top-right of the page, set the UI
   language to **FA (Persian)** — Persian translations are only captured when
   the UI is in FA mode. This persists in `.browser-data/`, so you only do it
   once.
3. Press **ENTER** in the terminal to start.
4. For each phrase it opens the clip, downloads the video, and saves it under:

   ```
   videos/<level>-<emotion>/<phrase>/<phrase> [<id>].mp4
   ```

   plus an `info.txt` per folder with the English phrase and Persian
   translation.

### Stopping and resuming

- Press **`q`** or **Ctrl+C** to stop gracefully after the current download.
- Progress is written back into `phrases.json` (each item gets a `status` of
  `done` / `partial` / `error`). Re-running skips finished items and resumes
  partial ones, so it's safe to stop and restart.

---

## Workflow (summary)

```
┌─────────────┐  npm run extract     ┌────────────────────────────────┐
│  You + site │ ───────────────────▶ │ extract_phrase/phrases.json     │
│  set filters│  (pick Level+Emotion) │ [{phrase, url, level, emotion}] │
└─────────────┘                      └───────────────┬────────────────┘
                                                      │  npm run prepare
                                                      ▼
                                       ┌────────────────────────────────┐
                                       │        ./phrases.json           │
                                       └───────────────┬────────────────┘
                                                      │  npm run download
                                                      ▼
                                       ┌────────────────────────────────┐
                                       │   videos/<level>-<emotion>/…    │
                                       └────────────────────────────────┘
```

---

## Troubleshooting

| Problem | Fix |
| --- | --- |
| Extractor shows *"browser is not supported"* | Make sure Google Chrome is installed; the extractor needs real Chrome, not the bundled engine. |
| `npx playwright install chromium` fails | Re-run it; corporate proxies/VPNs sometimes block the download. |
| Downloader can't decrypt cookies | Use password `1234` (env var `COOKIE_PASSWORD` or the prompt). |
| No Persian translations in `info.txt` | Set the site UI language to **FA** before pressing ENTER in the downloader. |
| Want to re-download a phrase | Remove its `"status": "done"` from `phrases.json` (and delete its folder). |

---

## Notes

- `videos/`, `*.zip`, `node_modules/`, `.browser-data/`, screenshots, and a
  plain `cookies.json` are git-ignored (see `.gitignore`).
- The encrypted cookie files (`cookies/patreon.json`, `cookies/playphrase.json`)
  are committed; they are useless without the password. Rotate/remove them if
  you don't want them in history.

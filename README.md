# Research Desk

An offline research notebook and file manager for the Mac. Built for people who want one place to write up what they did, link the files, and keep an automatic record of their work.

## Download and install

1. Go to **Releases** (on the right of this page) and download the zip for your Mac: **Research-Desk-mac-arm64.zip** for Apple silicon (M1 or newer), or **Research-Desk-mac-x64.zip** for an Intel Mac. (Apple menu → About This Mac shows which you have.)
2. Double-click the zip to unzip it, then drag **Research Desk** into your **Applications** folder.
3. Open it. The first time, macOS will say it can't verify the developer, because the app isn't registered with Apple. Open **System Settings → Privacy & Security**, scroll down and click **Open Anyway**. You only need to do this once.

Works on Macs with Apple silicon and on Intel Macs.

## Features

- **One folder = one project.** The app only sees the folders you add. Nothing else on your Mac is touched.
- **Left:** write-up pages and every file in the project folder. Double-click a file to open it in its usual app (Stata for .dta/.do, Word for .docx, Excel for .xlsx). Right-click for Show in Finder, Copy path, or Insert link.
- **Middle:** a write-up editor with headings, lists, checklists, tables and highlights, from the toolbar or the **Format** and **Insert** menus. Drag a file from the left panel (or from Finder, if it is inside the project) to add a clickable link that shows its path. Nothing is copied or moved.
- **File manager:** new folders and text files, rename, duplicate, cut/copy/paste, drag onto a folder to move (hold ⌥ to copy), drag files in from Finder to copy them into the project, and Move to Trash (always recoverable from the Mac Trash). Select several files with ⌘-click or ⇧-click. Links in your write-ups, tags and version history follow files when you move or rename them.
- **Tags:** mark files and pages as raw, cleaned, draft, final, needs re-run, important, or your own tags. Click a tag under the filter box, or type `#final` in it, to show only those files.
- **Search everything (⌘F):** one search across write-ups, file names, tags and the activity log.
- **Export:** any write-up page to PDF or Word (.docx).
- **Weekly summary:** hours per day, files new or changed, notes, write-ups edited and open to-dos for any week, with PDF export.
- **Version history:** each time a text file (.do, .txt, .md, .csv, .tex, .R, .py and similar, up to 2 MB) changes, a copy is kept (last 100 per file). Compare any two saves line by line, restore an old version, or save it as a separate copy.
- **References and citations:** each project has a References page. Paste a DOI, a link to an article, an article title or BibTeX, or create a citation from a PDF (Research Desk finds the DOI or title on its first pages). Choose APA 7th, MLA 9th, Chicago (author-date or notes), Harvard, IEEE or Vancouver. Copy formatted references (with italics) into Word, insert citations into your write-ups with the Cite button (⌘⇧C), and exports to PDF and Word get the reference list automatically. For LaTeX, `references.bib` in the project folder is kept up to date; use `\cite{key}` and `\bibliography{references}`.
- **Research notes and write-ups:** pages are kept in two groups. *Research notes* are for tracking: run logs, model notes, reading notes. *Write-ups* are your drafts and final documents, with templates for a paper or thesis chapter and a reference list that fills itself in from your citations.
- **Fonts and equations:** a Word-style toolbar with Home, Insert and Equation tabs. Pick a font and size for selected text (Times New Roman, Georgia, Palatino, Garamond, Calibri, Arial and more), or set a font for the whole page. The Equation tab takes LaTeX with a live preview and buttons for symbols, Greek letters, structures and common econometrics equations (regression, fixed effects, DiD, OLS, Oaxaca). Equations export to PDF and to Word.
- **Themes:** View → Theme: System, Light, Dark, Pitch Black or Terminal.
- **Right:** the activity log. It records files you open, new, changed, moved and removed files (including ones Stata saved while the app was closed, marked "while away"), your own notes, focus sessions and work time.
- **Top bar:** clock and date, session timer (pauses after 5 minutes of idle), focus timer (25/5, 50/10, 90/15 or 15/3) with Mac notifications.

## Offline and private

- The app works offline. The only time it goes online is when you add a reference: it then looks up the details at doi.org and api.crossref.org, or opens the link you pasted. Your PDFs and notes are never uploaded.
- All other network requests are blocked inside the app, and the page has a strict Content Security Policy.
- Your notes, log and time records are saved inside each project, in a hidden `.researchdesk` folder:
  - `pages/` – your write-ups (HTML) and `index.json`
  - `activity.jsonl` – the activity log, one JSON entry per line
  - `time.json` – seconds worked per day
  - `snapshot.json` – the file list used to spot changes made while the app was closed
  - `tags.json` – tags on files and pages
  - `versions/` – saved copies of text files for version history
  - `references.json` – your references (the project's `references.bib` is generated from it)
  - `trash/` – deleted write-up pages
- The list of projects is in `~/Library/Application Support/Research Desk/projects.json`.

Because everything lives in the project folder, copying or backing up the folder keeps your notes and history with your data.

## Keyboard shortcuts

| Action | Keys |
|---|---|
| Headings 1–3 / normal text | ⌘⌥1, ⌘⌥2, ⌘⌥3 / ⌘⌥0 |
| Bold, italic, underline | ⌘B, ⌘I, ⌘U |
| Bulleted, numbered, checklist | ⌘⇧8, ⌘⇧7, ⌘⇧9 |
| Insert table | ⌘⌥T |
| Link to a file | ⌘K |
| Insert date and time | ⌘⇧D |
| Search everything | ⌘F |
| Find a file | ⌘P |
| New folder | ⌘⇧N |
| Export page as PDF / Word | ⌘E / ⌘⇧E |
| Weekly summary | ⌘⇧W |
| References | ⌘⇧R |
| Insert citation (at the cursor) | ⌘⇧C |
| Insert equation | ⌃= |
| New write-up | ⌘N |
| Files panel: rename, duplicate, trash | Return, ⌘D, ⌘⌫ |
| Files panel: copy, cut, paste | ⌘C, ⌘X, ⌘V |
| New write-up page | ⌘N |
| Add a note to the log | ⌘⇧L |
| Start/pause focus timer | ⌘⇧F |
| Back to projects | ⌘⇧H |
| Hide/show side panels | ⌘⌥[ and ⌘⌥] |

While writing you can also type `# `, `## `, `### `, `- `, `1. `, `[] ` or `> ` at the start of a line. In a table, Tab moves to the next cell and adds a row at the end.

## Run from source

You need Node.js 20 or newer.

```bash
npm install
npm start
```

## Automatic builds

Pushing a version tag builds the app on GitHub Actions for Apple silicon and Intel, and publishes a Release with both zips:

```bash
git tag v1.2.0
git push origin v1.2.0
```

The workflow is in `.github/workflows/release.yml`. You can also run it by hand from the Actions tab (the zips then appear under the run's Artifacts).

## Build the Mac app yourself

On a Mac with Apple silicon:

```bash
npm install
npm run build
```

The app appears in `dist/Research Desk-darwin-arm64/`. The build signs it ad hoc (no Apple developer account needed). The first time you open it, right-click the app and choose **Open**, or allow it under **System Settings → Privacy & Security → Open Anyway**.

For an Intel Mac, change `--arch=arm64` to `--arch=x64` in `package.json`.

## Project layout

```
src/main.js              app window, menus, folder scanning and watching, saving
src/preload.js           the only bridge between the page and the app
src/renderer/index.html  layout
src/renderer/styles.css  look (light and dark mode)
src/renderer/app.js      interface: projects, file tree, editor, activity log, timers
build/icon.icns          app icon
```

## License

MIT. See `LICENSE`. The citation style files in `src/csl` come from the [Citation Style Language project](https://github.com/citation-style-language/styles) and are licensed under CC BY-SA 3.0.

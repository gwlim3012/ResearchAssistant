# ResearchAssistant (Workspace)

A local, personal web app for reading papers and keeping dated research notes in one place.

## Features

- **Papers** – add PDFs or arXiv IDs; organize with folders, categories, tags and reading status; highlight and annotate.
- **Translate on select** – drag over a passage to see a translation.
- **Paper chat** – ask Claude or GPT about the open paper and send answers to a memo or a note.
- **Paper summary** – one click writes a structured summary (motivation, method and results, conclusion, strengths and weaknesses) into the paper info tab.
- **Notes** – per-topic, per-date markdown notes with tags, images, file attachments, linked papers and a monthly calendar.
- **Research graph** – AI reads a topic's notes and traces how the thinking moved: your ideas form the main line from the starting problem to where you are now, and what each idea led to (findings, verified or rejected hypotheses, open problems, parked directions) branches off beside it; each arrow says why you moved on to the next idea. Click a node for the result, your thinking at the time, meeting feedback and the source sentence. "Copy outline" gives the storyline as Markdown for drafting an Introduction.
- **Canvas** – a free-form board per note: text boxes, images, shapes and pen handwriting (tablet friendly).
- **Search** – one search across papers, highlights, notes and chats.
- **Claude connection (MCP)** – lets Claude read and write your papers and notes directly.

## Install

**Windows app** – download `Workspace-Setup-<version>.exe` from the Releases page and run it. The installer is not code-signed, so Windows SmartScreen may ask you to confirm ("More info" → "Run anyway").

**From source** – requires Node.js 22 or later.

```
npm install
npm start        # runs in the browser at http://localhost:4870
npm run app      # runs as a desktop app
npm run dist     # builds the Windows installer into release/
```

If the project path is long, `npm run dist` can fail on the Windows 260-character path limit; build from a short path.

## Usage

- **Sync** – everything is saved as plain files in one "research folder". Put that folder inside a Google Drive (or other) synced folder and open the app on another PC with the same folder. Change the folder in **Option**.
- **Chat and translation with a Claude subscription** – install Claude Code and run `claude auth login`; the app then calls it locally. An Anthropic or OpenAI API key also works; enter it in **Option**. Keys are stored only in `~/.research-workspace/config.json`.
- **MCP** – copy the entry shown under **Option → Connect Claude** into Claude's `mcpServers` settings:

  ```json
  {
    "research-workspace": {
      "command": "node",
      "args": ["<this folder>/node_modules/tsx/dist/cli.mjs", "<this folder>/server/mcp.ts"]
    }
  }
  ```

- **AI helpers** – "Summarize" in the reader, "Research graph" in a note topic, and right-click a paper → "Organize with AI" (picks a category, adds tags and files it in a folder; asks before moving a paper that already has a category or folder) all use the model chosen in the reader's Chat tab. To keep usage down, the paper text is sent as a cached prefix (follow-up questions on the same paper read it from the prompt cache), long chat histories are trimmed, and an AI translation of the same passage is reused from a local cache.
- **Assistant** – a tab for app-wide requests ("find recent papers on X and add the ones I pick", "summarize this week's notes", "prepare a briefing for my next meeting"). It works through the app's own MCP tools only: with your Claude subscription (Claude Code) or with GPT using an OpenAI API key. Conversations are kept in a list (titled by a short summary of the task), stay after restarting the app, and can be deleted one by one.
- **Usage indicator** – next to the model picker in the reader's Chat and in the Assistant. With a Claude subscription it shows how much of the 5-hour and weekly limits is used (hover for reset times), read from what Claude Code reports with each answer, so it appears after the first answer. API keys cannot report a remaining balance, so those show the tokens used by the last answer.
- **Sync button** – re-reads the research folder (useful right after another PC or the Drive client has brought in changes).
- **Tag filter** – pick several tags in the sidebar, or click a tag right in the paper list; only papers that have all of the picked tags stay. The picked tags show above the list with a Clear button. To edit a paper's tags, click the empty space next to them or the pencil.
- **Calendar** – a tab showing entries from every topic by date; click one to open it.
- **To-do list** – in the Calendar tab. Click a day and type to add a to-do for it (or one with no date); check it off in the list or right on the calendar. Overdue, upcoming and undated items are grouped; double-click to edit, and deleting offers Undo. Stored as `todos.json` in the research folder, so it syncs like everything else.
- **Themes** – Option → Theme offers eight looks (Blue Gray, Graphite, Ocean, Sage, Sand, Plum, Rose and the dark Midnight), each with a small preview.
- **Notes** – pick a topic, add a dated entry, add tags such as `meeting` or `seminar`. Paste images or drop files into the editor. Open **Canvas** to arrange content freely or write with a pen.
- **Experiment record** – "+ Experiment" in a note inserts a Markdown block (hypothesis, command, commit, environment, results table, conclusion, next step) at the cursor.
- **Safe saving** – files are written to a temporary file and then swapped in, so a crash mid-save cannot leave a half-written file. A note is re-checked right before it is written; if it was changed elsewhere (another PC, the Assistant, an outside MCP client) the app asks instead of overwriting, and whichever version you discard is copied to `.trash` in the research folder. The Assistant must read a note before it can replace it. When a save makes a paper's highlight list shorter, the previous list is kept in `.trash` (last five per paper).
- **Canvas keys** – `V` select, `T` text, `P` pen, `H` highlighter, `E` eraser, `R`/`O`/`L`/`A` shapes, `Ctrl+Z` undo, `Ctrl+wheel` zoom, `Space`+drag pan.

# Workspace

Workspace is a research assistant app that keeps your papers, notes, and ideas in one place. You can read and highlight papers, write notes by date, and look back at how your ideas have developed. AI helps along the way by translating passages, summarizing papers, and mapping out your notes.

![Highlighting and translating a passage while reading a paper](docs/reader.png)

## Features

- **Papers** – Add a PDF or an arXiv ID, and the title, authors and year are filled in for you. Organize papers with folders, tags and reading status.
- **Reading** – Select text to translate it, highlight it or attach a note. You can also ask AI about the paper or have it write a summary.
- **Notes** – Markdown notes organized by topic and date, with images, files, paper citations and a canvas for handwriting.
- **Research graph** – AI reads your notes and lays out your ideas and their results as a flowchart.
- **Calendar** – See all your notes and to-dos by date.
- **Assistant** – Ask for things across the whole app, such as "Summarize this week's notes."

![Research graph](docs/graph.png)

![Paper list](docs/papers.png)

![Calendar and to-dos](docs/calendar.png)

<sub>The notes and to-dos in these screenshots are sample data.</sub>

## Install

**Windows** – Download `Workspace-Setup-<version>.exe` from [Releases](https://github.com/gwlim3012/ResearchAssistant/releases) and run it. The installer isn't code-signed, so if Windows shows a warning, click **More info → Run anyway**.

**macOS** – TBA

**From source** – Requires Node.js 22 or later.

```
npm install
npm start        # open in the browser (http://localhost:4870)
npm run app      # open as a desktop app
npm run dist     # build the Windows installer (may fail if the folder path is long)
```

## Settings

Click the gear icon (Option) at the top right of the app.

- **Storage** – Everything is saved as ordinary files in a single research folder. Put that folder in Google Drive to pick up where you left off on another PC.
- **AI** – If you have a Claude subscription, install Claude Code and run `claude auth login` once. Anthropic and OpenAI API keys also work. Keys are stored only on your PC, in `~/.research-workspace/config.json`.
- **Use from Claude (MCP)** – Paste the configuration shown under "Connect Claude" into Claude's `mcpServers`, and Claude can read and write your papers and notes.

import { useEffect, useState } from 'react';
import { THEMES, tokens, applyTheme, currentTheme } from './theme';
import { api, Config, ConfigPatch, Models } from './api';

const BASE: Record<string, string> = { '--bg': '#f2f4f7', '--panel': '#ffffff', '--s2': '#eef1f5', '--s3': '#e1e7ef', '--line': '#dde2e9', '--m2': '#9aa5b1', '--muted': '#677487', '--text': '#1f2937', '--accent': '#4f6787', '--accent-soft': '#e6ebf2' };

export function Settings() {
  const [theme, setTheme] = useState(currentTheme);
  const [cfg, setCfg] = useState<Config | null>(null);
  const [models, setModels] = useState<Models | null>(null);
  const [dirInput, setDirInput] = useState('');
  const [copy, setCopy] = useState(true);
  const [claudeKey, setClaudeKey] = useState('');
  const [openaiKey, setOpenaiKey] = useState('');
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');

  const loadModels = () => {
    setModels(null);
    api.models().then(setModels).catch(() => setModels({ claude: [], openai: [], claudeError: '', openaiError: '' }));
  };
  useEffect(() => {
    api.config().then((c) => {
      setCfg(c);
      setDirInput(c.dataDir);
    });
    loadModels();
  }, []);

  async function apply(patch: ConfigPatch, done: string, reloadModels = false) {
    setMsg('');
    setError('');
    try {
      const c = await api.saveConfig(patch);
      setCfg(c);
      setDirInput(c.dataDir);
      setMsg(done);
      // 위쪽 동기화 표시를 갱신한다.
      window.dispatchEvent(new Event('rw-config'));
      if (reloadModels) loadModels();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (!cfg) return <div className="settings"><p>Loading…</p></div>;
  const mcpJson = JSON.stringify({ 'research-workspace': cfg.mcp }, null, 2);
  const dirChanged = dirInput.trim() !== '' && dirInput.trim() !== cfg.dataDir;

  return (
    <div className="settings">
      <h2>Theme</h2>
      <div className="themes">
        {THEMES.map((t) => {
          const c = t.id === 'bluegray' ? BASE : tokens(t);
          return (
            <button key={t.id} className={'theme-card' + (theme === t.id ? ' on' : '')} aria-pressed={theme === t.id} onClick={() => { applyTheme(t.id); setTheme(t.id); }}>
              {/* 작은 미리보기: 위 막대, 사이드바, 목록 줄, 강조 버튼 */}
              <svg viewBox="0 0 120 74" aria-hidden="true">
                <rect width="120" height="74" rx="6" fill={c['--bg']} />
                <rect width="120" height="12" fill={c['--panel']} />
                <rect x="6" y="4.5" width="16" height="3" rx="1.5" fill={c['--text']} />
                <rect x="28" y="3" width="16" height="6" rx="3" fill={c['--accent-soft']} />
                <rect x="48" y="4.5" width="12" height="3" rx="1.5" fill={c['--m2']} />
                <rect y="12.5" width="30" height="62" fill={c['--panel']} />
                <rect x="4" y="18" width="22" height="6" rx="2" fill={c['--s3']} />
                <rect x="4" y="28" width="18" height="3" rx="1.5" fill={c['--m2']} />
                <rect x="4" y="35" width="20" height="3" rx="1.5" fill={c['--m2']} />
                <rect x="4" y="42" width="14" height="3" rx="1.5" fill={c['--m2']} />
                <rect x="36" y="18" width="22" height="8" rx="3" fill={c['--accent']} />
                <rect x="36" y="31" width="78" height="37" rx="4" fill={c['--panel']} stroke={c['--line']} />
                <rect x="41" y="37" width="44" height="3.2" rx="1.6" fill={c['--text']} />
                <rect x="41" y="43.5" width="28" height="2.6" rx="1.3" fill={c['--muted']} />
                <rect x="92" y="36.5" width="16" height="5" rx="2" fill={c['--s2']} />
                <line x1="36" y1="50" x2="114" y2="50" stroke={c['--line']} />
                <rect x="41" y="55" width="38" height="3.2" rx="1.6" fill={c['--text']} />
                <rect x="41" y="61.5" width="24" height="2.6" rx="1.3" fill={c['--muted']} />
              </svg>
              <span>{t.name}</span>
            </button>
          );
        })}
      </div>

      <h2>Research folder</h2>
      <p>
        Paper PDFs, highlights and memos, <b>research notes</b>, and chat history are all saved in this folder as plain files. If the
        folder is inside a Google Drive for desktop sync folder, everything syncs together and you see the same content on your other PCs.
      </p>
      <div className={'notice' + (cfg.inDrive ? '' : ' error')}>
        {cfg.inDrive
          ? 'The research folder is inside a Google Drive sync folder. Everything, including research notes, is synced.'
          : 'The research folder is outside Google Drive, so it is saved on this PC only. Switch to a folder inside Drive below.'}
      </div>
      <div className="row">
        <input className="grow" value={dirInput} disabled={cfg.locked} onChange={(e) => setDirInput(e.target.value)} placeholder="e.g. G:\My Drive\ResearchWorkspace" />
        <button
          className="primary"
          disabled={cfg.locked || !dirChanged}
          onClick={() => apply({ dataDir: dirInput, copy }, copy ? 'Research folder changed and existing content copied.' : 'Research folder changed.')}
        >
          Save
        </button>
      </div>
      {!cfg.locked && (
        <label className="chk" style={{ marginTop: 8 }}>
          <input type="checkbox" checked={copy} onChange={(e) => setCopy(e.target.checked)} />
          When changing folders, copy papers and notes from the current folder to the new one (files already in the new folder are not overwritten)
        </label>
      )}
      {cfg.locked && <p className="hint">The folder is fixed by the launch option (--data) and can’t be changed here.</p>}
      {cfg.suggestions.length > 0 && !cfg.locked && !cfg.inDrive && (
        <p className="hint">
          Google Drive locations found on this PC:{' '}
          {cfg.suggestions.map((s) => (
            <button key={s} className="link" onClick={() => setDirInput(s)}>{s}</button>
          ))}
        </p>
      )}
      {cfg.suggestions.length === 0 && !cfg.locked && (
        <p className="hint">No Google Drive folder was found on this PC. Install Google Drive for desktop, then enter the path of a folder inside it.</p>
      )}
      {msg && <div className="notice">{msg}</div>}
      {error && <div className="notice error">{error}</div>}

      <h2>Connect Claude (MCP, no extra charge)</h2>
      <p>
        Lets the Claude you already use (desktop app, Claude Code) read and write the papers and notes in this research folder directly.
        It runs within your subscription and needs no API key. Once connected, you can ask Claude things like "Save today's conversation
        to my research notes", "Summarize this paper", or "Find what last week's notes say about the scheduler".
      </p>
      <p>Add the entry below to the Claude app's MCP server settings (<code>mcpServers</code>) and restart Claude.</p>
      <pre>{mcpJson}</pre>
      <button onClick={() => navigator.clipboard.writeText(mcpJson).then(() => setMsg('MCP settings copied.'))}>Copy settings</button>
      <p className="hint">If you move this app's folder, the path changes and you need to register it again.</p>

      <h2>In-app chatbot: Claude subscription (no extra charge)</h2>
      <p>
        The app calls the Claude Code installed on this PC for the chatbot and translation. It runs Claude Code as signed in with your
        own subscription, so there is no API billing and usage counts against your subscription limits. The app never reads or stores your sign-in details.
      </p>
      <div className={'notice' + (models?.subscription.length ? '' : ' error')}>
        {models ? (models.subscription.length ? `Connected: ${models.subscriptionStatus}` : models.subscriptionStatus) : 'Checking…'}
      </div>
      {models && !models.subscription.length && (
        <>
          <ol>
            <li>Install Claude Code in PowerShell: <code>irm https://claude.ai/install.ps1 | iex</code></li>
            <li>In a new terminal, run <code>claude auth login</code> and sign in with your subscription account in the browser.</li>
            <li>Click "Check again" below.</li>
          </ol>
          <button onClick={loadModels}>Check again</button>
        </>
      )}
      <p className="hint">Long papers are sent in full with every question, so they use up subscription quota quickly. Translation uses haiku.</p>

      <h2>In-app chatbot: API keys (billed separately)</h2>
      <p>
        API keys are saved only in this PC's settings file, not in the research folder, so they are not synced to Drive. Saved keys are
        never shown again. API usage is billed by usage, separately from Claude and ChatGPT subscriptions.
      </p>
      <div className="keyrow">
        <label>Claude</label>
        <input className="grow" type="password" autoComplete="off" value={claudeKey} onChange={(e) => setClaudeKey(e.target.value)} placeholder={cfg.hasAnthropicKey ? 'Enter a new key to replace it' : 'Anthropic API key'} />
        <button disabled={!claudeKey.trim()} onClick={() => { apply({ anthropicKey: claudeKey }, 'Claude API key saved.', true); setClaudeKey(''); }}>Save</button>
        {cfg.hasAnthropicKey && <><span className="saved">Saved</span><button className="link" onClick={() => apply({ anthropicKey: '' }, 'Claude API key removed.', true)}>Remove</button></>}
      </div>
      <p className="hint">
        If no key is saved, this PC's <code>ANTHROPIC_API_KEY</code> environment variable or <code>ant auth login</code> sign-in is used.
        {models && (models.claude.length ? ` ${models.claude.length} Claude models are available.` : models.claudeError ? ` Current status: ${models.claudeError}` : '')}
      </p>
      <div className="keyrow">
        <label>GPT</label>
        <input className="grow" type="password" autoComplete="off" value={openaiKey} onChange={(e) => setOpenaiKey(e.target.value)} placeholder={cfg.hasOpenaiKey ? 'Enter a new key to replace it' : 'OpenAI API key'} />
        <button disabled={!openaiKey.trim()} onClick={() => { apply({ openaiKey }, 'OpenAI API key saved.', true); setOpenaiKey(''); }}>Save</button>
        {cfg.hasOpenaiKey && <><span className="saved">Saved</span><button className="link" onClick={() => apply({ openaiKey: '' }, 'OpenAI API key removed.', true)}>Remove</button></>}
      </div>
      <p className="hint">
        {models && (models.openai.length ? `${models.openai.length} GPT models are available.` : models.openaiError ? `Current status: ${models.openaiError}` : '')}
      </p>
      <p>Choose the chatbot model in the reader's Chat tab. The default is <code>claude-opus-5-6</code>.</p>

      <h2>Translation</h2>
      <p>
        The default engine is Google Translate, which works without a key. Switch the engine to Claude or GPT at the top of the reader
        for translations that follow the paper's context. Translating a selection sends the selected text to that service.
      </p>
      <div className="keyrow">
        <label>Claude translation</label>
        <select className="grow" value={cfg.translateClaudeModel} onChange={(e) => apply({ translateClaudeModel: e.target.value }, 'Claude translation model changed.')}>
          {[...new Set([cfg.translateClaudeModel, ...(models?.claude || [])])].map((m) => (
            <option key={m} value={m}>{m}</option>
          ))}
        </select>
      </div>
      <div className="keyrow">
        <label>GPT translation</label>
        <select className="grow" value={cfg.translateOpenaiModel} onChange={(e) => apply({ translateOpenaiModel: e.target.value }, 'GPT translation model changed.')}>
          <option value="">{models?.openai.length ? 'Choose a model' : 'Save an OpenAI key to choose a model'}</option>
          {[...new Set([cfg.translateOpenaiModel, ...(models?.openai || [])])].filter(Boolean).map((m) => (
            <option key={m} value={m}>{m}</option>
          ))}
        </select>
      </div>

      <h2>Using another PC</h2>
      <ol>
        <li>Install Google Drive for desktop and this app on the other PC too.</li>
        <li>On this screen, set the same Drive folder as the research folder. API keys are entered separately on each PC.</li>
        <li>Editing the same paper or note on two PCs at once can make Drive create conflict copies, so edit on one PC at a time.</li>
      </ol>

      <h2>Folder structure</h2>
      <pre>{`papers/        Paper PDFs and info (title, category, tags, reading status)
annotations/   Highlights, memos, and saved translations per paper
notes/         A folder per research topic, a Markdown file per date (research notes)
chats/         Chat history per paper
.trash/        Papers removed from the list`}</pre>
    </div>
  );
}

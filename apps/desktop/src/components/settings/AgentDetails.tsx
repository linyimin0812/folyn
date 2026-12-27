import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Copy } from 'lucide-react';
import { ADAPTERS, isAdapterId, type AdapterId } from '@folyn/cli-adapter';
import { useAiConfigStore } from '@/store/aiConfigStore';
import { useNavStore } from '@/store/navStore';
import { openFile } from '@/services/editorIoService';
import { externalFileProvider } from '@/services/externalFileProvider';
import { surfaceFor, supportsChat, type Agent } from '@/services/agentCatalog';
import { inspectAgents, installAgent, openAgentChat, openAgentTerminal, type Probe } from '@/services/agentRuntime';
import { Toggle } from './primitives';

function ConfigFile({ id }: { id: AdapterId }) {
  const { t } = useTranslation();
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { settingsFilePath: path, settingsFileTemplate } = ADAPTERS[id];
  async function open(create: boolean) {
    setBusy(true);
    setError('');
    try {
      if (!(await externalFileProvider.exists(path))) {
        if (!create) { setMissing(true); return; }
        await externalFileProvider.writeFile(path, settingsFileTemplate);
      }
      await openFile(path, path.split(/[\\/]/).pop()!);
      useNavStore.getState().setCurrentPage('editor');
    } catch (err) { setError(String(err)); }
    finally { setBusy(false); }
  }
  return <div className="flex flex-wrap gap-2 items-center">
    <button type="button" className="text-acc agent-link" disabled={busy} onClick={() => void open(false)}>{path}</button>
    {missing && <>
      <span>{t('settings:cli.settingsFile.missing', { path })}</span>
      <button type="button" className="btn btn-g btn-sm" disabled={busy} onClick={() => void open(true)}>{t('settings:cli.settingsFile.create')}</button>
    </>}
    {error && <span role="alert">{error}</span>}
  </div>;
}

export function AgentDetails({ agent, result, path, error }: { agent: Agent; result?: Probe | null; path: string; error?: string }) {
  const { t } = useTranslation();
  const { id } = agent;
  const override = useAiConfigStore(s => s.cliPaths[id] ?? '');
  const settings = useAiConfigStore(s => s.agentSettings);
  const defaultId = useAiConfigStore(s => s.cliAdapter);
  const { setCliAdapter, setAgentPreference, setCliPathFor, removeCustomAgent } = useAiConfigStore.getState();
  const [draft, setDraft] = useState(override);
  const [confirm, setConfirm] = useState(false);
  const [copied, setCopied] = useState(false);
  const [pathCopied, setPathCopied] = useState(false);
  const [notice, setNotice] = useState('');
  const [actionError, setActionError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { setDraft(override); }, [override, id]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setActionError('');
    try { await action(); }
    catch (err) { setActionError(String(err)); }
    finally { setBusy(false); }
  }

  const surface = surfaceFor(agent, settings);
  const install = agent.npm ? 'npm install -g ' + agent.npm + '@latest' : '';
  const link = agent.website ?? 'https://www.npmjs.com/package/' + agent.npm;
  const custom = id.startsWith('custom-');
  const manual = !!override.trim();

  async function applyPath(value: string) {
    setNotice('');
    setCliPathFor(id, value.trim());
    const [done] = await inspectAgents(true, true, agent);
    setNotice(done?.result?.path ? t('settings:cli.savedOk') : t('settings:cli.savedMissing'));
  }

  return <div className="agent-details">
    <div className="agent-detail-toolbar">
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="agent-segment" data-index={surface === 'chat' ? 0 : 1}>
          <i className="agent-seg-thumb" aria-hidden />
          {(['chat', 'terminal'] as const).map(value => <button key={value} type="button"
            aria-pressed={surface === value} disabled={value === 'chat' && !supportsChat(agent)}
            onClick={() => setAgentPreference(id, { surface: value })}>{value === 'chat' ? 'Chat' : 'CLI'}</button>)}
        </div>
        {supportsChat(agent) && <div className="agent-thinking">
          <span>{t('settings:cli.thinking')}</span>
          <Toggle label={agent.displayName + ' ' + t('settings:cli.thinking')}
            value={settings.preferences[id]?.thinking !== false} disabled={surface === 'terminal'}
            onChange={thinking => setAgentPreference(id, { thinking })} />
        </div>}
        {defaultId !== id && <button type="button" className="btn btn-g btn-sm agent-btn-outline" onClick={() => setCliAdapter(id)}>{t('settings:cli.setDefault')}</button>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {path && surface === 'chat' && <button type="button" className="btn btn-p btn-sm" onClick={() => openAgentChat(agent)}>{t('ai:panel.newSession')}</button>}
        {path && <button type="button" className="btn btn-g btn-sm agent-btn-outline" onClick={() => openAgentTerminal(agent, path)}>{t('settings:cli.openTerminal', { agent: agent.displayName })}</button>}
      </div>
    </div>
    <p className="agent-hint">{supportsChat(agent) ? t('settings:cli.surfaceHint') : t('settings:cli.terminalOnly')}</p>
    <form className="agent-path-form" onSubmit={e => {
      e.preventDefault();
      if (!busy && draft.trim() !== override.trim()) void run(() => applyPath(draft));
    }}>
      <div className="flex items-center justify-between gap-2">
        <span className="agent-path-source">{manual ? t('settings:cli.sourceManual') : t('settings:cli.sourceAuto')}</span>
        {manual && <button type="button" className="agent-link text-acc" disabled={busy} onClick={() => void run(() => applyPath(''))}>
          {t('settings:cli.resetAuto')}
        </button>}
      </div>
      <div className="flex items-center flex-wrap gap-2">
        <input className="fi2 flex-1 min-w-0" value={draft} placeholder={result?.path ?? agent.executable}
          autoCapitalize="off" spellCheck={false} aria-label={agent.displayName + ' ' + t('settings:cli.cliPath.label')}
          onChange={e => { setDraft(e.target.value); setNotice(''); }} />
        <button type="submit" className="btn btn-g btn-sm agent-btn-outline" disabled={busy || (draft.trim() === override.trim() && !!path)}>
          {t('settings:cli.apply')}
        </button>
      </div>
    </form>
    {notice && !actionError && <div className="agent-inline-notice" role="status"><Check size={12} />{notice}</div>}
    {(error || actionError) && !path && <span role="alert" className="text-red">{actionError || error}</span>}
    {actionError && path && <span role="alert" className="text-red">{actionError}</span>}
    {path && <div className="agent-resolved">
      <code className="select-text">{path}</code>
      <button type="button" className="agent-link inline-flex items-center gap-1.5 text-acc" onClick={() => {
        void navigator.clipboard?.writeText(path);
        setPathCopied(true);
      }}>{pathCopied ? <Check size={12} /> : <Copy size={12} />}{t(pathCopied ? 'settings:cli.copied' : 'settings:cli.copyPath')}</button>
    </div>}
    {custom && <code>{(surface === 'chat' ? agent.acpArgs : agent.args)?.join(' ')}</code>}
    {isAdapterId(id) && <ConfigFile id={id} />}
    {!custom && <div className="flex flex-wrap items-center gap-2">
      {install && !path && <>
        <code className="select-text">{install}</code>
        <button type="button" className="btn btn-p btn-sm" disabled={busy} onClick={() => void run(() => installAgent(agent))}>
          {t('settings:cli.runInstall')}
        </button>
        <button type="button" disabled={busy} className="btn btn-g btn-sm agent-btn-outline" onClick={() => void run(async () => {
          await navigator.clipboard.writeText(install);
          setCopied(true);
        })}>{t(copied ? 'settings:cli.copied' : 'settings:cli.copy')}</button>
      </>}
      <button type="button" className="text-acc agent-link" disabled={busy} onClick={() => void run(async () => {
        const { open } = await import('@tauri-apps/plugin-shell');
        await open(link);
      })}>{t('settings:cli.instructions')} ↗</button>
    </div>}
    {custom && <div><button type="button" className="text-red agent-link" onClick={() => confirm ? removeCustomAgent(id) : setConfirm(true)}>
      {t(confirm ? 'settings:cli.confirmRemove' : 'settings:cli.remove')}
    </button></div>}
  </div>;
}

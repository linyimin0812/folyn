import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowDown, ArrowUp, ChevronRight, Plus, RefreshCw } from 'lucide-react';
import { useAiConfigStore } from '@/store/aiConfigStore';
import { inspectAgents, useAgents, type Probe } from '@/services/agentRuntime';
import { surfaceFor, supportsChat } from '@/services/agentCatalog';
import { AgentIcon } from '../ai/AgentIcon';
import { Toggle } from './primitives';
import { AddAgent } from './AddAgent';
import { AgentDetails } from './AgentDetails';
import './cliSettings.css';

function Usage({ result }: { result?: Probe | null }) {
  const { t } = useTranslation();
  if (!result?.limits?.length) return <span>{result?.apiKey ? 'API key' : t('settings:cli.noData')}</span>;
  return <div className="w-full">{result.limits.map(({ usedPercent, windowDurationMins: mins, resetsAt }, index) => {
    const left = Math.max(0, Math.ceil((resetsAt * 1000 - Date.now()) / 60000));
    return <div className="agent-limit" key={index} title={new Date(resetsAt * 1000).toLocaleString()}>
      <span>{mins % 1440 === 0 ? mins / 1440 + 'd' : mins % 60 === 0 ? mins / 60 + 'h' : mins + 'm'}</span>
      <i><b style={{ width: usedPercent + '%' }} /></i>
      <strong>{Math.round(usedPercent)}%</strong>
      <span>{left >= 1440 ? Math.floor(left / 1440) + 'd ' + Math.floor(left % 1440 / 60) + 'h' : Math.floor(left / 60) + 'h ' + left % 60 + 'm'}</span>
    </div>;
  })}</div>;
}

export function CliSettings() {
  const { t } = useTranslation();
  const { list, settings, defaultId, resolve } = useAgents(true);
  const setOrder = useAiConfigStore(s => s.setAgentOrder);
  const setPreference = useAiConfigStore(s => s.setAgentPreference);
  const [expanded, setExpanded] = useState<string>();
  const [visited, setVisited] = useState<string[]>([]);
  const [adding, setAdding] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshNotice, setRefreshNotice] = useState('');
  const noticeTimer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(noticeTimer.current), []);

  const manual = !!settings.order;
  const ids = list.map(a => a.id);
  const installed = list.filter(a => !!resolve(a).path).length;

  function openRow(id: string, show: boolean) {
    if (show) setVisited(v => v.includes(id) ? v : [...v, id]);
    setExpanded(show ? id : undefined);
  }

  function move(index: number, delta: number) {
    const order = [...ids];
    order.splice(index + delta, 0, ...order.splice(index, 1));
    setOrder(order);
  }

  async function refresh() {
    if (refreshing) return;
    setRefreshing(true);
    setRefreshNotice('');
    try {
      const checks = await inspectAgents(true, true);
      const found = checks.filter(c => c.result?.path).length;
      setRefreshNotice(t('settings:cli.refreshDone', { count: found }));
      clearTimeout(noticeTimer.current);
      noticeTimer.current = setTimeout(() => setRefreshNotice(''), 4000);
    } finally { setRefreshing(false); }
  }

  return <section className="agent-settings">
    <header>
      <div className="agent-heading">
        <h2>{t('settings:cli.title')} <small>{t('settings:cli.count', { count: list.length })}</small></h2>
        <span className="agent-found">{t('settings:cli.installedCount', { count: installed })}</span>
      </div>
      <span className="agent-sort-label">{t('settings:cli.sort')}</span>
      <div className="agent-segment" data-index={manual ? 1 : 0}>
        <i className="agent-seg-thumb" aria-hidden />
        <button type="button" aria-pressed={!manual} onClick={() => setOrder(null)}>{t('settings:cli.frequent')}</button>
        <button type="button" aria-pressed={manual} onClick={() => setOrder(ids)}>{t('settings:cli.manual')}</button>
      </div>
      <button type="button" className="agent-refresh" disabled={refreshing} title={t('settings:cli.refreshHint')}
        onClick={() => void refresh()}>
        <RefreshCw size={14} className={refreshing ? 'agent-spin' : ''} />{refreshing ? t('settings:cli.scanning') : t('settings:cli.refresh')}
      </button>
    </header>
    {refreshNotice && <p className="agent-status-line" role="status">{refreshNotice}</p>}
    <div className="agent-list">
      <div className="agent-grid agent-labels" aria-hidden>
        <span /><span className="agent-usage">{t('settings:cli.account')}</span>
        <span>{t('settings:cli.thinking')}</span><span>{t('settings:cli.menu')}</span><span />
      </div>
      {list.map((agent, index) => {
        const { id, displayName } = agent;
        const { path, check } = resolve(agent);
        const result = check?.result;
        const pending = !check || (check.scanning && !result);
        const show = expanded === id;
        const pref = settings.preferences[id];
        const terminal = surfaceFor(agent, settings) === 'terminal';
        const toggle = () => openRow(id, !show);
        return <div key={id} className="agent-item" data-open={show}>
          <div className="agent-grid agent-row" data-open={show}>
            <div className="agent-main">
              {manual && <div className="agent-move">
                <button type="button" aria-label={displayName + ' ↑'} disabled={!index} onClick={() => move(index, -1)}><ArrowUp size={13} /></button>
                <button type="button" aria-label={displayName + ' ↓'} disabled={index === ids.length - 1} onClick={() => move(index, 1)}><ArrowDown size={13} /></button>
              </div>}
              <button type="button" className="agent-name" aria-expanded={show} aria-label={displayName} onClick={toggle}>
                <span className="agent-icon"><AgentIcon id={id} size={21} /></span>
                <span className="min-w-0 flex-1">
                  <span className="agent-title"><strong className="truncate">{displayName}</strong>
                    {id === defaultId && <small>{t('settings:cli.default')}</small>}
                    {!pending && !path && <small className="agent-badge-missing">{t(check?.error ? 'settings:cli.failed' : 'settings:cli.missing')}</small>}
                  </span>
                  <span className={'agent-meta' + (path ? ' font-mono' : '')}>
                    {pending ? t('settings:cli.scanning') : path ? <>
                      {result?.version ? 'v' + result.version : agent.executable}
                      {result?.latest && <span className="agent-latest">→ {result.latest}</span>}
                      {' · '}{terminal ? 'CLI' : 'Chat'}
                      {agent.acpArgs && !terminal && ' · ACP'}
                      {check?.scanning && <RefreshCw size={10} className="agent-inline-spin" aria-label={t('settings:cli.scanning')} />}
                      {result?.latest && <b className="agent-upgrade">{t('settings:cli.upgrade')}</b>}
                    </> : t(`settings:cli.adapters.${id}.description`, { defaultValue: agent.executable })}
                  </span>
                </span>
              </button>
            </div>
            <div className="agent-usage">
              {path ? <Usage result={result} />
                : pending ? <span className="agent-dash">…</span>
                : agent.npm ? <button type="button" className="agent-install" onClick={() => openRow(id, true)}>{t('settings:cli.install')}</button>
                : <span className="agent-dash">—</span>}
            </div>
            <Toggle label={displayName + ' ' + t('settings:cli.thinking')} value={pref?.thinking !== false}
              disabled={terminal || !supportsChat(agent)} onChange={thinking => setPreference(id, { thinking })} />
            <Toggle label={displayName + ' ' + t('settings:cli.menu')} disabled={id === defaultId}
              value={!pref?.hidden} onChange={visible => setPreference(id, { hidden: !visible })} />
            <button type="button" className="agent-more" aria-expanded={show} aria-label={displayName + ' ' + t('settings:cli.details')} onClick={toggle}>
              <ChevronRight size={15} />
            </button>
          </div>
          {visited.includes(id) && <div className="agent-collapse" data-open={show}>
            <div className="agent-collapse-inner">
              <AgentDetails agent={agent} path={path} result={result} error={check?.error} />
            </div>
          </div>}
        </div>;
      })}
      <button type="button" className="agent-add" aria-expanded={adding} onClick={() => setAdding(!adding)}>
        <span className="agent-icon"><Plus size={18} /></span>
        <span className="min-w-0 text-left"><strong className="block">{t('settings:cli.add')}</strong><span className="agent-meta">{t('settings:cli.addHint')}</span></span>
      </button>
      {adding && <AddAgent close={id => { setAdding(false); if (id) openRow(id, true); }} />}
    </div>
  </section>;
}

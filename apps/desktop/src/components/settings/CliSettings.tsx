import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowDown, ArrowUp, ChevronRight, Plus, RefreshCw } from 'lucide-react';
import { useAiConfigStore } from '@/store/aiConfigStore';
import { inspectAgents, installAgent, useAgents } from '@/services/agentRuntime';
import type { Agent } from '@/services/agentCatalog';
import { AgentIcon } from '../ai/AgentIcon';
import { AddAgent } from './AddAgent';
import { AgentDetails } from './AgentDetails';
import './cliSettings.css';

export function CliSettings() {
  const { t } = useTranslation();
  const { list, settings, defaultId, resolve } = useAgents(true);
  const setOrder = useAiConfigStore(s => s.setAgentOrder);
  const [expanded, setExpanded] = useState<string>();
  const [visited, setVisited] = useState<string[]>([]);
  const [adding, setAdding] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [rowBusy, setRowBusy] = useState('');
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

  async function refreshRow(agent: Agent) {
    if (rowBusy) return;
    setRowBusy(agent.id);
    try { await inspectAgents(true, true, agent); }
    finally { setRowBusy(''); }
  }

  async function upgrade(agent: Agent) {
    if (rowBusy) return;
    setRowBusy(agent.id);
    try { await installAgent(agent); }
    catch (err) { setRefreshNotice(String(err)); }
    finally { setRowBusy(''); }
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
      {list.map((agent, index) => {
        const { id, displayName } = agent;
        const { path, check } = resolve(agent);
        const result = check?.result;
        const pending = !check || (check.scanning && !result);
        const show = expanded === id;
        const toggle = () => openRow(id, !show);
        const busy = rowBusy === id;
        const description = id.startsWith('custom-') ? '' : t(`settings:cli.adapters.${id}.description`);
        return <div key={id} className="agent-item" data-open={show}>
          <div className="agent-row" data-open={show}>
            {manual && <div className="agent-move">
              <button type="button" aria-label={displayName + ' ↑'} disabled={!index} onClick={() => move(index, -1)}><ArrowUp size={13} /></button>
              <button type="button" aria-label={displayName + ' ↓'} disabled={index === ids.length - 1} onClick={() => move(index, 1)}><ArrowDown size={13} /></button>
            </div>}
            <button type="button" className="agent-name" aria-expanded={show} aria-label={displayName} onClick={toggle}>
              <span className="agent-icon"><AgentIcon id={id} size={22} /></span>
              <span className="min-w-0 flex-1">
                <span className="agent-title"><strong className="truncate">{displayName}</strong>
                  {id === defaultId && <small>{t('settings:cli.default')}</small>}
                  {!pending && !path && <small className="agent-badge-missing">{t(check?.error ? 'settings:cli.failed' : 'settings:cli.missing')}</small>}
                </span>
                <span className={'agent-meta' + (path ? ' font-mono' : '')}>
                  {pending ? t('settings:cli.scanning') : path ? <>
                    {result?.version && 'v' + result.version}
                    {result?.latest && <span className="agent-latest"> → {result.latest}</span>}
                    {result?.version && ' · '}{path}
                    {check?.scanning && <RefreshCw size={10} className="agent-inline-spin" aria-label={t('settings:cli.scanning')} />}
                  </> : agent.executable}
                </span>
                {show && description && <span className="agent-desc">{description}</span>}
              </span>
            </button>
            <div className="agent-actions">
              {show && !pending && path && result?.latest && (
                <button type="button" className="agent-action" disabled={busy} onClick={() => void upgrade(agent)}>
                  {t('settings:cli.upgrade')}
                </button>
              )}
              {show && !pending && !path && agent.npm && (
                <button type="button" className="agent-action" onClick={() => openRow(id, true)}>
                  {t('settings:cli.install')}
                </button>
              )}
              {show && !pending && (
                <button type="button" className="agent-action" disabled={busy} onClick={() => void refreshRow(agent)}>
                  <RefreshCw size={12} className={busy ? 'agent-spin' : ''} />{t('settings:cli.refresh')}
                </button>
              )}
              {!show && (
                <button type="button" className="agent-more" aria-expanded={show} aria-label={displayName + ' ' + t('settings:cli.details')} onClick={toggle}>
                  <ChevronRight size={15} />
                </button>
              )}
            </div>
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

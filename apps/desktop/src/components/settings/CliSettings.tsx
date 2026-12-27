import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Copy, Lightbulb, Loader2 } from 'lucide-react';
import { useAiConfigStore } from '@/store/aiConfigStore';
import { useNavStore } from '@/store/navStore';
import { listAdapters, buildAdapterVersionCommand, buildAdapterDetectCommand, detectedExecutables, type AdapterId } from '@folyn/cli-adapter';
import { externalFileProvider } from '@/services/externalFileProvider';
import { openFile } from '@/services/editorIoService';
import { buildShellSidecar, isWindowsPlatform } from '@/utils/shellSidecar';
import { ADAPTER_ICON } from '../ai/adapterIcons';

const agents = listAdapters();

async function executeProbe(command: string) {
  const { Command } = await import('@tauri-apps/plugin-shell');
  const [name, args] = buildShellSidecar(command);
  return Command.create(name, args, isWindowsPlatform() ? { encoding: 'gbk' } : undefined).execute();
}

type TestStatus = { testing: boolean; result?: { success: boolean; message: string } };
type SettingsFileState =
  | { kind: 'idle' }
  | { kind: 'missing' }
  | { kind: 'creating' }
  | { kind: 'error'; message: string };

function basename(p: string): string {
  // Separator-agnostic: Windows adapter paths use backslashes, so a `/`-only
  // lastIndexOf would return the full path (see file-type-editors.md,
  // "Common Mistake: `/`-only basename").
  return p.substring(Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')) + 1);
}

export function CliSettings() {
  const { t } = useTranslation();
  const cliPaths = useAiConfigStore((s) => s.cliPaths);
  const setCliPathFor = useAiConfigStore((s) => s.setCliPathFor);
  // Per-adapter test result state, keyed by adapter id.
  const [testStatus, setTestStatus] = useState<Record<string, TestStatus>>({});
  // Per-adapter "open settings file" state, keyed by adapter id.
  const [settingsFileState, setSettingsFileState] = useState<Record<string, SettingsFileState>>({});
  const defaultId = useAiConfigStore(s => s.cliAdapter);
  const setDefault = useAiConfigStore(s => s.setCliAdapter);
  const [detectingIds, setDetectingIds] = useState<AdapterId[]>([]);
  const missing = agents.filter(a => !cliPaths[a.id]?.trim()).map(a => a.id);
  const platform = isWindowsPlatform() ? 'win32' : /Mac/i.test(navigator.platform) ? 'darwin' : 'linux';

  function showResult(id: AdapterId, success: boolean, message: string) {
    setTestStatus(s => ({ ...s, [id]: { testing: false, result: { success, message } } }));
  }

  async function detect(ids: AdapterId[]) {
    setDetectingIds(ids);
    try {
      const output = await executeProbe(buildAdapterDetectCommand(ids, platform));
      // which/where can exit nonzero when only some of the agents are installed.
      const paths = detectedExecutables(ids, output.stdout, platform);
      for (const id of ids) {
        if (useAiConfigStore.getState().cliPaths[id] !== cliPaths[id]) continue;
        const path = paths[id];
        if (path) setCliPathFor(id, path);
        showResult(id, !!path, path ? t('settings:cli.cliPath.detected', { path }) : t('settings:cli.cliPath.notInstalled'));
      }
    } catch (error) {
      for (const id of ids) showResult(id, false, t('settings:cli.cliPath.cannotRun', { error: String(error) }));
    } finally {
      setDetectingIds([]);
    }
  }

  async function testVersion(id: AdapterId, path: string) {
    setTestStatus(s => ({ ...s, [id]: { testing: true } }));
    try {
      const output = await executeProbe(buildAdapterVersionCommand(id, path, platform));
      if (output.code === 0) {
        showResult(id, true, output.stdout.trim().split('\n').pop() || t('settings:cli.test.success'));
      } else {
        showResult(id, false, output.stderr.trim() || t('settings:cli.test.exitCode', { code: output.code }));
      }
    } catch (error) {
      showResult(id, false, t('settings:cli.test.cannotRun', { error: String(error) }));
    }
  }

  async function openAdapterSettings(adapterId: string, path: string) {
    const st = settingsFileState[adapterId];
    if (st?.kind === 'creating') return;
    try {
      const exists = await externalFileProvider.exists(path);
      if (!exists) {
        setSettingsFileState((s) => ({ ...s, [adapterId]: { kind: 'missing' } }));
        return;
      }
      await openFile(path, basename(path));
      useNavStore.getState().setCurrentPage('editor');
      setSettingsFileState((s) => ({ ...s, [adapterId]: { kind: 'idle' } }));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setSettingsFileState((s) => ({ ...s, [adapterId]: { kind: 'error', message } }));
    }
  }

  async function createAdapterSettings(adapterId: string, path: string, template: string) {
    setSettingsFileState((s) => ({ ...s, [adapterId]: { kind: 'creating' } }));
    try {
      await externalFileProvider.writeFile(path, template);
      await openFile(path, basename(path));
      useNavStore.getState().setCurrentPage('editor');
      setSettingsFileState((s) => ({ ...s, [adapterId]: { kind: 'idle' } }));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setSettingsFileState((s) => ({ ...s, [adapterId]: { kind: 'error', message } }));
    }
  }

  return (
    <div className="mb-8">
      <div className="pb-3 mb-5 border-b border-brd2 flex items-baseline gap-2">
        <div className="text-[length:var(--fs-title)] font-bold text-t1 tracking-[-0.01em]">{t('settings:cli.title')}</div>
        <div className="text-[length:var(--fs-sub)] text-t3">{t('settings:cli.description')}</div>
      </div>
      <div className="text-[length:var(--fs-meta)] text-t3 mb-3">
        {t('settings:cli.adapterHint')}
      </div>
      <div className="flex flex-wrap items-center gap-2 mb-4">
        <label className="flex items-center gap-2 text-[length:var(--fs-field)] text-t2">
          {t('settings:cli.cliAdapter')}
          <select className="fi2 h-[30px] bg-inp" value={defaultId} onChange={e => setDefault(e.target.value)}>
            {agents.map(a => <option key={a.id} value={a.id}>{a.displayName}</option>)}
          </select>
        </label>
        <button type="button" className="btn btn-g btn-sm ml-auto" onClick={() => detect(missing)}
          disabled={!missing.length || !!detectingIds.length || missing.some(id => testStatus[id]?.testing)}>
          {t('settings:cli.detectMissing')}
        </button>
      </div>
      <div className="flex flex-col gap-3">
        {agents.map((a) => {
          const path = cliPaths[a.id] ?? '';
          const st = testStatus[a.id] ?? { testing: false };
          const sf = settingsFileState[a.id] ?? { kind: 'idle' };
          const detecting = detectingIds.includes(a.id);
          return (
            <div
              key={a.id}
              className="rounded-lg border border-brd bg-surf px-3.5 py-3"
            >
              <div className="flex items-baseline gap-2 mb-2">
                <img src={ADAPTER_ICON[a.id]} alt="" className="w-4 h-4 self-center" aria-hidden />
                <div className="text-[length:calc(var(--ui-font-size))] font-bold text-t1 font-mono">{a.displayName}</div>
              </div>
              <div className="text-[length:var(--fs-meta)] text-t3 mb-2">{t(`settings:cli.adapters.${a.id}.description`, { defaultValue: a.description })}</div>
              <div className="text-[length:var(--fs-field)] font-semibold text-t2 mb-[5px] flex items-center gap-1.5">
                {t('settings:cli.cliPath.label')}
              </div>
              <div style={{ display: 'flex', alignItems: 'center' }}>
                <input
                  className="fi2 w-full flex-1 min-w-0 h-[30px] py-[5px] px-2.5 rounded-l-md border border-r-0 border-brd bg-inp text-t1 text-[length:var(--fs-desc)] outline-none font-ui transition-[border-color] duration-100 focus:border-acc"
                  value={path}
                  aria-label={`${a.displayName} ${t('settings:cli.cliPath.label')}`}
                  disabled={st.testing}
                  onChange={(e) => {
                    setCliPathFor(a.id, e.target.value);
                    setTestStatus(s => ({ ...s, [a.id]: { testing: false } }));
                  }}
                  placeholder={a.executable}
                  autoCapitalize="off"
                />
                <button
                  className="shrink-0 h-[30px] px-3 inline-flex items-center rounded-r-md border border-l-0 border-brd bg-accdim hover:bg-hov text-acc text-[length:var(--fs-desc)] font-ui transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  title={t('settings:cli.cliPath.detectTitle')}
                  disabled={!!detectingIds.length || st.testing}
                  onClick={() => detect([a.id])}
                >{detecting ? <Loader2 size={13} className="animate-spin" /> : t('settings:cli.cliPath.detect')}</button>
                <button
                  className="shrink-0 h-[30px] px-3 ml-1.5 inline-flex items-center rounded-md border border-brd bg-accdim hover:bg-hov text-acc text-[length:var(--fs-desc)] font-ui transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  disabled={st.testing || detecting}
                  onClick={() => testVersion(a.id, path)}
                >{st.testing ? t('settings:cli.test.testing') : t('settings:cli.test.label')}</button>
              </div>
              {st.result && (
                <div className="mt-1 flex items-start gap-1.5">
                  <span
                    role="status"
                    className={`text-[length:var(--fs-meta)] leading-relaxed break-all ${st.result.success ? 'text-[var(--green)]' : 'text-[var(--red)]'}`}
                  >
                    {st.result.message}
                  </span>
                  <button
                    type="button"
                    className="shrink-0 text-t3 hover:text-t1 transition-colors"
                    title={t('settings:cli.result.copy')}
                    aria-label={t('settings:cli.result.copy')}
                    onClick={() => { void navigator.clipboard.writeText(st.result!.message); }}
                  >
                    <Copy size={11} aria-hidden="true" />
                  </button>
                </div>
              )}
              {sf.kind === 'missing' && (
                <div className="mt-2 rounded-md border border-brd2 bg-surf2 px-2.5 py-1.5 flex items-center gap-2">
                  <span style={{ fontSize: 11, color: 'var(--red, #f06a6a)' }}>
                    {t('settings:cli.settingsFile.missing', { path: a.settingsFilePath })}
                  </span>
                  <span style={{ fontSize: 10.5 }} className="text-t3">{t('settings:cli.settingsFile.missingHint')}</span>
                  <button
                    className="btn btn-g btn-sm"
                    style={{ marginLeft: 'auto' }}
                    title={t('settings:cli.settingsFile.createTitle')}
                    onClick={() => createAdapterSettings(a.id, a.settingsFilePath, a.settingsFileTemplate)}
                  >{t('settings:cli.settingsFile.create')}</button>
                </div>
              )}
              {sf.kind === 'error' && (
                <div className="mt-2" style={{ fontSize: 11, color: 'var(--red, #f06a6a)' }}>
                  {sf.message}
                </div>
              )}
              <div className="text-[length:var(--fs-meta)] text-t3 mt-1">{t('settings:cli.cliPath.hint')}</div>
              <div className="text-[length:var(--fs-meta)] mt-0.5">
                <button
                  type="button"
                  className="font-mono text-acc hover:underline cursor-pointer disabled:opacity-50 disabled:cursor-default"
                  title={t('settings:cli.settingsFile.title')}
                  disabled={sf.kind === 'creating'}
                  onClick={() => openAdapterSettings(a.id, a.settingsFilePath)}
                >{a.settingsFilePath}</button>
              </div>
            </div>
          );
        })}
      </div>
      <div className="info-c bg-surf2 border border-brd2 rounded-lg py-3 px-3.5 flex gap-2.5 mt-4">
        <Lightbulb size={17} className="shrink-0 mt-px text-acc" />
        <div>
          <h4 className="text-[length:var(--fs-row)] font-semibold text-t1 m-0 mb-0.5">{t('settings:cli.usage.title')}</h4>
          <p className="text-[length:var(--fs-meta)] text-t3 leading-normal m-0">{t('settings:cli.usage.description')}</p>
        </div>
      </div>
    </div>
  );
}

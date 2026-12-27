import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAiConfigStore } from '@/store/aiConfigStore';

interface Recipe { name: string; executable: string; args: string[] }

async function fetchRecipes(): Promise<Recipe[]> {
  const response = await fetch('https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json', {
    credentials: 'omit', signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(String(response.status));
  const { agents } = await response.json();
  const recipes: Recipe[] = [];
  for (const entry of agents) {
    const { npx, uvx } = entry?.distribution ?? {};
    const dist = npx ?? uvx;
    if (!dist || typeof entry.name !== 'string' || typeof dist.package !== 'string' ||
      !/^(@[\w.-]+\/)?[\w][\w.-]*(@[\w.-]+)?$/.test(dist.package)) continue;
    const args = dist.args ?? [];
    if (!Array.isArray(args) || args.some(arg => typeof arg !== 'string' || /[\r\n\0]/.test(arg))) continue;
    recipes.push({ name: entry.name, executable: npx ? 'npx' : 'uvx', args: [...(npx ? ['-y'] : []), dist.package, ...args] });
  }
  return recipes.sort((a, b) => a.name.localeCompare(b.name));
}

export const splitArgs = (input: string) => input.split(/\r?\n/).filter(Boolean);

export function AddAgent({ close }: { close: (id?: string) => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [program, setProgram] = useState('');
  const [args, setArgs] = useState('');
  const [acp, setAcp] = useState(false);
  const [chatArgs, setChatArgs] = useState('');
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [registry, setRegistry] = useState(false);
  const add = useAiConfigStore(s => s.addCustomAgent);
  async function load() {
    setLoading(true);
    setError(false);
    try { setRecipes(await fetchRecipes()); } catch { setError(true); }
    finally { setLoading(false); }
  }
  return (
    <form className="agent-details" onSubmit={e => {
      e.preventDefault();
      if (!name.trim() || !program.trim()) return;
      const id = 'custom-' + crypto.randomUUID();
      add({ id, displayName: name.trim(), executable: program.trim(), args: splitArgs(args),
        acpArgs: acp ? splitArgs(chatArgs) : undefined });
      close(id);
    }}>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn btn-g btn-sm" disabled={loading} onClick={load}>
          {loading ? t('settings:cli.scanning') : t('settings:cli.catalog')}
        </button>
        {error && <span role="alert">{t('settings:cli.catalogError')}</span>}
        {!!recipes.length && <select className="fi2" aria-label={t('settings:cli.catalog')} defaultValue="" onChange={e => {
          const recipe = recipes[Number(e.target.value)];
          if (!recipe) return;
          setName(recipe.name);
          setProgram(recipe.executable);
          setChatArgs(recipe.args.join('\n'));
          setArgs(recipe.args.slice(0, recipe.executable === 'npx' ? 2 : 1).join('\n'));
          setAcp(true);
          setRegistry(true);
        }}>
          <option value="" disabled>ACP</option>
          {recipes.map((recipe, index) => <option key={index} value={index}>{recipe.name}</option>)}
        </select>}
      </div>
      {registry && <p className="text-amber">{t('settings:cli.trust')}</p>}
      <label>{t('settings:cli.name')}<input className="fi2" required value={name} onChange={e => setName(e.target.value)} /></label>
      <label>{t('settings:cli.cliPath.label')}<input className="fi2" placeholder="my-agent" required value={program} onChange={e => setProgram(e.target.value)} /></label>
      <label>CLI · {t('settings:cli.args')}<textarea className="fi2" rows={2} value={args} onChange={e => setArgs(e.target.value)} /></label>
      <label className="flex items-center gap-2"><input type="checkbox" checked={acp} onChange={e => setAcp(e.target.checked)} /> Chat · ACP stdio</label>
      {acp && <label>Chat · {t('settings:cli.args')}<textarea className="fi2" rows={3} placeholder="--acp" value={chatArgs} onChange={e => setChatArgs(e.target.value)} /></label>}
      <div className="flex gap-2">
        <button type="submit" className="btn btn-p btn-sm" disabled={!program.trim() || !name.trim()}>{t('settings:cli.add')}</button>
        <button type="button" className="btn btn-g btn-sm" onClick={() => close()}>{t('settings:cli.cancel')}</button>
      </div>
    </form>
  );
}

/**
 * 存储与分享 settings tab. Lists every registered storage provider
 * (built-in R2/Qiniu/OSS + trusted-extension-contributed providers) and
 * renders the active provider's own config form — each provider brings its
 * form via the registry, so built-ins and extensions are the same kind of
 * thing.
 */
import { useTranslation } from 'react-i18next';
import { useStorageConfigStore } from '@/services/storage/storageConfigStore';
import { getAllProviders } from '@/services/storage/registry';
import { StorageProviderIcon } from '@/components/icons/StorageProviderIcon';
import { IconSelect } from '@/components/common/IconSelect';


export function StorageSharingSettings() {
  const { t } = useTranslation();
  const providers = getAllProviders();
  const activeProvider = useStorageConfigStore((s) => s.activeProvider);
  const setActiveProvider = useStorageConfigStore((s) => s.setActiveProvider);
  const configs = useStorageConfigStore((s) => s.configs);
  const saveProviderConfig = useStorageConfigStore((s) => s.saveProviderConfig);
  const removeProviderConfig = useStorageConfigStore((s) => s.removeProviderConfig);

  // Falling back to the first provider is right for rendering, but the user
  // must know their selection disappeared rather than silently edit another
  // provider's credentials.
  const selectedEntry = providers.find((p) => p.id === activeProvider) ?? null;
  const activeEntry = selectedEntry ?? providers[0] ?? null;
  const fellBack = selectedEntry === null && activeEntry !== null;
  const activeCfg = activeEntry ? (configs[activeEntry.id] ?? activeEntry.defaultConfig) : null;
  const Form = activeEntry?.configForm;

  return (
    <div className="mb-8">
      <div className="pb-3 mb-5 border-b border-brd2 flex items-baseline gap-2">
        <h1 className="text-[length:var(--fs-title)] font-bold text-t1 tracking-[-0.01em] m-0">{t('settings:storage.title')}</h1>
        <div className="text-[length:var(--fs-sub)] text-t3">{t('settings:storage.description')}</div>
      </div>

      {providers.length === 0 && (
        <div className="rounded-lg border border-brd2 bg-[color-mix(in_srgb,var(--surf2)_40%,transparent)] p-4">
          <p className="m-0 mb-1 text-[length:var(--fs-row)] font-semibold text-t1">{t('settings:storage.empty.title')}</p>
          <p className="m-0 text-[length:var(--fs-desc)] leading-relaxed text-t3">{t('settings:storage.empty.description')}</p>
        </div>
      )}

      {fellBack && (
        <p className="m-0 mb-3 text-[length:var(--fs-desc)] text-[var(--amber)]">{t('settings:storage.fallbackNotice')}</p>
      )}

      {/* Provider selector */}
      <div className="mb-5">
        <div className="text-[length:var(--fs-field)] font-semibold text-t2 mb-[5px]">{t('settings:storage.provider.label')}</div>
        <IconSelect
          value={activeEntry?.id ?? ''}
          onChange={setActiveProvider}
          options={providers.map((p) => {
            const cfg = configs[p.id] ?? p.defaultConfig;
            const configured = p.isConfigured(cfg);
            const suffix = configured ? '' : ` (${t('settings:storage.provider.notConfigured')})`;
            return {
              value: p.id,
              label: t(p.labelKey),
              icon: <StorageProviderIcon icon={p.icon} />,
              suffix,
            };
          })}
        />
      </div>

      {/* Active provider form (each provider ships its own) */}
      {Form && activeEntry && (
        <Form
          config={activeCfg}
          onSave={(cfg) => saveProviderConfig(activeEntry.id, cfg)}
          onRemove={() => removeProviderConfig(activeEntry.id)}
        />
      )}
    </div>
  );
}

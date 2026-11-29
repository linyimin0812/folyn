// 「显示简介」对话框：侧栏条目（vault 内 / 外部文件 / 外部文件夹）右键
// 菜单的 Get Info。数据来自 itemInfoService（stat 一次），渲染为一个小
// 模态：名称 / 类型 / 大小 / 位置 / 创建 / 修改时间。只读展示——没有
// 编辑、没有额外操作按钮（极简，与 TableConvertDialog 同 overlay 风格）。

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fetchItemInfo, formatItemSize, formatItemDate, type ItemInfo } from '@/services/itemInfoService';
import { useToastStore } from '@/store/toastStore';
import { FileIcon } from '@/components/icons/FileIcon';

export interface ItemInfoDialogTarget {
  path: string;
  name: string;
  isExternal: boolean;
}

interface ItemInfoDialogProps {
  target: ItemInfoDialogTarget | null;
  onClose: () => void;
}

export function ItemInfoDialog({ target, onClose }: ItemInfoDialogProps): React.JSX.Element | null {
  const { t, i18n } = useTranslation();
  const [info, setInfo] = useState<ItemInfo | null>(null);
  const [loading, setLoading] = useState(false);

  // target 变化 → 拉取信息。失败（文件已不存在等）toast + 自动关闭。
  useEffect(() => {
    if (!target) return;
    let cancelled = false;
    setLoading(true);
    setInfo(null);
    fetchItemInfo({ path: target.path, name: target.name, isExternal: target.isExternal, language: i18n.language })
      .then((result) => {
        if (cancelled) return;
        if (!result) {
          useToastStore.getState().push(t('sidebar:info.unavailable'));
          onClose();
          return;
        }
        setInfo(result);
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [target, i18n.language, t, onClose]);

  // Esc 关闭。挂全局 keydown（对话框无输入焦点语义）。
  useEffect(() => {
    if (!target) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [target, onClose]);

  if (!target) return null;

  const rows: Array<{ key: string; label: string; value: string }> = info
    ? [
        { key: 'kind', label: t('sidebar:info.kind'), value: info.kind === 'dir' ? t('sidebar:info.folder') : t('sidebar:info.file') },
        { key: 'type', label: t('sidebar:info.type'), value: info.typeLabel || '—' },
        { key: 'size', label: t('sidebar:info.size'), value: formatItemSize(info.size) },
        { key: 'location', label: t('sidebar:info.location'), value: info.absPath },
        { key: 'created', label: t('sidebar:info.created'), value: formatItemDate(info.birthtime) },
        { key: 'modified', label: t('sidebar:info.modified'), value: formatItemDate(info.mtime) },
      ]
    : [];

  return (
    <div
      className="fixed inset-0 z-[10000] bg-black/45 flex items-center justify-center animate-[fadeIn_.15s]"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        className="bg-panel border border-brd2 rounded-xl shadow-[0_16px_48px_rgba(0,0,0,.2)] w-[460px] max-w-[92vw] animate-[slideUp_.2s] overflow-hidden"
        role="dialog"
        aria-label={t('sidebar:info.title')}
      >
        <div className="flex items-center justify-between py-3.5 px-[18px] border-b border-brd font-semibold text-sm">
          <span>{t('sidebar:info.title')}</span>
          <button
            className="w-6 h-6 rounded-md bg-transparent border-none cursor-pointer text-t3 hover:text-t1 hover:bg-hov text-sm leading-none"
            onClick={onClose}
            aria-label={t('sidebar:info.close')}
          >
            ✕
          </button>
        </div>
        <div className="py-4 px-[18px]">
          {/* 名称行：图标 + 粗体名（macOS Get Info 风格，替代原先的 mono 代码盒） */}
          <div className="flex items-center gap-2.5 mb-3.5 min-w-0">
            <span className="shrink-0 w-5 h-5 flex items-center justify-center [&>svg]:w-5 [&>svg]:h-5">
              <FileIcon filename={target.name} isDir={info?.kind === 'dir'} />
            </span>
            <span className="text-sm font-semibold text-t1 break-all leading-snug">{target.name}</span>
          </div>
          {loading && <div className="text-xs text-t3">{t('sidebar:info.loading')}</div>}
          {!loading && info && (
            <dl className="grid grid-cols-[88px_1fr] gap-x-3 gap-y-2 text-xs">
              {rows.map((row) => (
                <div key={row.key} className="contents">
                  <dt className="text-t3 pt-0.5 shrink-0">{row.label}</dt>
                  <dd className={row.key === 'location' ? 'font-mono text-t2 break-all' : 'text-t1'}>{row.value}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      </div>
    </div>
  );
}

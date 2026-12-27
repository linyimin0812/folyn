import { isAdapterId } from '@folyn/cli-adapter';
import { Terminal } from 'lucide-react';
import deepseek from '@/assets/providers/deepseek.svg';
import kimi from '@lobehub/icons-static-svg/icons/kimi-color.svg';
import minimax from '@lobehub/icons-static-svg/icons/minimax-color.svg';
import antigravity from '@lobehub/icons-static-svg/icons/antigravity-color.svg';
import qwen from '@lobehub/icons-static-svg/icons/qwen-color.svg';
import grok from '@lobehub/icons-static-svg/icons/grok.svg';
import { ADAPTER_ICON } from './adapterIcons';

const acpIcons: Record<string, string> = { dsh: deepseek, kimi, minimax, antigravity, qwen, grok };

export function AgentIcon({ id, size = 18 }: { id: string; size?: number }) {
  const src = isAdapterId(id) ? ADAPTER_ICON[id] : acpIcons[id];
  return src ? <img src={src} width={size} height={size} alt="" className="object-contain" />
    : <Terminal size={size} aria-hidden />;
}

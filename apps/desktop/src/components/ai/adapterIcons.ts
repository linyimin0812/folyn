import zcodeIcon from '@lobehub/icons-static-svg/icons/zai.svg';
import claudeIcon from '@/assets/agents/claude_code.svg';
import codexIcon from '@/assets/agents/codex.svg';
import geminiIcon from '@/assets/agents/gemini.svg';
import opencodeIcon from '@/assets/agents/opencode.svg';
import piIcon from '@/assets/agents/pi.svg';
import qoderIcon from '@/assets/agents/qoder.svg';

export const ADAPTER_ICON: Record<import('@folyn/cli-adapter').AdapterId, string> = {
  claude: claudeIcon,
  codex: codexIcon,
  gemini: geminiIcon,
  opencode: opencodeIcon,
  pi: piIcon,
  zcode: zcodeIcon,
  qoder: qoderIcon,
  'qoder-cn': qoderIcon,
};

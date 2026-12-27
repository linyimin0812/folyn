import { ADAPTERS, isAdapterId } from '@folyn/cli-adapter';
import { getInputModeDef } from './inputModes';
import { ADAPTER_ICON } from './adapterIcons';

export function AgentCliTag({ modeId, adapterId }: { modeId: string; adapterId?: string }) {
  const id = adapterId && isAdapterId(adapterId) ? adapterId : undefined;
  const modeDef = getInputModeDef(modeId);
  const modeLabel = modeDef?.label ?? modeId;
  const iconSrc = id ? ADAPTER_ICON[id] : undefined;

  return (
    <>
      {iconSrc && (
        <img src={iconSrc} alt="" className="w-[13px] h-[13px]" />
      )}
      <span className="font-semibold text-t2">{id ? ADAPTERS[id].displayName : 'Agent CLI'}</span>
      <span className="text-t3">|</span>
      <span className="text-t3">{modeLabel}</span>
    </>
  );
}

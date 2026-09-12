// Brand mark renderer for gateway platforms: the platform's own asset when
// one ships, otherwise the neutral stroke glyph.
import { Icon } from '@renderer/ui/components/icon';
import css from '../gateway-panel.module.css';
import { makeScoped } from '../scoped';
import type { PlatformMeta } from './platform';
import { platformMeta } from './platform';

const m = makeScoped(css);

export function PlatformMark({ platform, size = 15 }: { platform: string; size?: number }): React.JSX.Element {
  const meta: PlatformMeta = platformMeta(platform);
  if (meta.img || meta.svg) {
    return <img src={meta.img || meta.svg} width={size} height={size} alt="" className={m('gw-plat-img')} />;
  }
  return <Icon name={meta.icon ?? 'plat-generic'} size={size} />;
}

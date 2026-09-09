// Brand mark renderer for gateway platforms. Official vectors render
// monochrome through a current-color mask (tile state tinting keeps working);
// the one official raster (feishu .ico — no obtainable vector) shows its own
// brand colour; non-brand platforms fall back to the neutral stroke glyph.
import { Icon } from '@renderer/ui/components/icon';
import type { CSSProperties } from 'react';
import type { PlatformMeta } from './platform';
import { platformMeta } from './platform';
import css from '../gateway-panel.module.css';
import { makeScoped } from '../scoped';

const m = makeScoped(css);

export function PlatformMark({ platform, size = 15 }: { platform: string; size?: number }): React.JSX.Element {
  const meta: PlatformMeta = platformMeta(platform);
  if (meta.svg) {
    const style: CSSProperties = {
      width: size,
      height: size,
      maskImage: `url(${meta.svg})`,
      WebkitMaskImage: `url(${meta.svg})`,
    };
    return <span aria-hidden className={m('gw-plat-mark')} style={style} />;
  }
  if (meta.img) {
    return <img src={meta.img} width={size} height={size} alt="" className={m('gw-plat-img')} />;
  }
  return <Icon name={meta.icon ?? 'plat-generic'} size={size} />;
}

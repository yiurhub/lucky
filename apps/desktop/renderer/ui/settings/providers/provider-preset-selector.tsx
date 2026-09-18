// ProviderPresetSelector — cc-switch's quick-fill preset grid, ported to the
// add-provider dialog. Rendered at the top of the form in custom mode only.
// Selecting a preset fills the whole form (name, baseUrl, api, icon,
// category, websiteUrl, models) via onPresetChange; the category is derived
// from the preset exactly like cc-switch's useProviderCategory — never a
// manual field. Search (Ctrl/Cmd+F) + sort (original / A-Z) mirror cc-switch's
// ProviderPresetSelector header.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { ProviderPresetItem } from '@lucky/services-providers/presets.js';
import { Icon } from '@renderer/ui/components/icon';
import { ProviderIcon } from '@renderer/ui/components/provider-icon';
import { Skeleton, useAdaptiveCount } from '@renderer/ui/primitives';
import css from '../providers-panel.module.css';
import { makeScoped } from '../scoped';

const sc = makeScoped(css);

/** One preset row of GET /api/v1/providers/presets — the backend's own type. */
export type ProviderPreset = ProviderPresetItem;

type SortMode = 'original' | 'name';

/** Per-category hint line — cc-switch's getCategoryHint vocabulary, with the
 *  official hint adapted to lucky (no browser-login flow). */
const CATEGORY_HINTS: Record<string, string> = {
  official: '💡 官方服务商 · 直连官方 API',
  cn_official: '💡 国内官方 · 只需填写 API Key，请求地址已预设',
  cloud_provider: '💡 云服务商 · 托管账号认证（如 AWS Bedrock），无需 API Key',
  aggregator: '💡 聚合服务 · 只需填写 API Key 即可使用',
  third_party: '💡 第三方 · 需要填写 API Key 和请求地址',
  custom: '💡 自定义配置需手动填写所有必要字段',
  omo: '💡 OMO 配置管理 Agent 模型分配（oh-my-opencode 兼容）',
  'omo-slim': '💡 OMO Slim · Oh My OpenCode 精简配置',
};

function categoryHint(category?: string): string {
  return category && CATEGORY_HINTS[category] ? CATEGORY_HINTS[category] : '💡 选择预设后可继续调整下方字段';
}

/** One real preset row: 26px glyph + 6px padding + 1px border each side, plus
 *  the grid's 6px gap. The placeholder must use the same number or its rows
 *  drift out of step with the loaded grid. */
const PRESET_ROW_PX = 46;

interface ProviderPresetSelectorProps {
  /** 'custom' when the custom/blank entry is selected, a preset id otherwise. */
  selectedPresetId: string | null;
  /** Current derived category — drives the hint line. */
  category?: string;
  /** Called with the preset id and, for non-custom picks, the full preset so
   *  the caller can fill the form without re-fetching. */
  onPresetChange: (presetId: string, preset?: ProviderPreset) => void;
}

export function ProviderPresetSelector({
  selectedPresetId,
  category,
  onPresetChange,
}: ProviderPresetSelectorProps): React.JSX.Element {
  const [presets, setPresets] = useState<ProviderPreset[] | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortMode, setSortMode] = useState<SortMode>('original');
  const containerRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    void window.lucky.providers
      .presets()
      .then((ps) => {
        if (!cancelled) setPresets(Array.isArray(ps) ? ps : []);
      })
      .catch(() => {
        if (!cancelled) setPresets([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Click outside closes the search (cc-switch parity with its Popover).
  useEffect(() => {
    if (!searchOpen) return;
    const handle = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setSearchOpen(false);
        setSearchQuery('');
      }
    };
    document.addEventListener('mousedown', handle);
    return () => document.removeEventListener('mousedown', handle);
  }, [searchOpen]);

  // Ctrl/Cmd+F opens search — capture + stopPropagation so the provider
  // list's own Ctrl+F and the browser's never fire underneath.
  useEffect(() => {
    const handle = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        e.stopPropagation();
        setSearchOpen(true);
        requestAnimationFrame(() => searchInputRef.current?.focus());
      }
    };
    globalThis.addEventListener('keydown', handle, true);
    return () => globalThis.removeEventListener('keydown', handle, true);
  }, []);

  // Placeholder footprint: same fill rule as every other skeleton in the app,
  // worn on the real grid's class so the track count comes from the grid itself.
  const [skeletonCount, skeletonRef] = useAdaptiveCount({ rowHeight: PRESET_ROW_PX, min: 6 });

  const visible = useMemo(() => {
    if (!presets) return null;
    const q = searchQuery.trim().toLowerCase();
    let list = presets;
    if (q) {
      list = list.filter((p) => p.name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q));
    }
    if (sortMode === 'name') list = [...list].sort((a, b) => a.name.localeCompare(b.name));
    return list;
  }, [presets, searchQuery, sortMode]);

  return (
    <div ref={containerRef} className={sc('provider-preset')}>
      <div className={sc('provider-preset-head')}>
        <span className={sc('provider-preset-label')}>预设供应商</span>
        {searchOpen ? (
          <input
            ref={searchInputRef}
            type="text"
            className={sc('provider-preset-search-input')}
            placeholder="搜索服务商…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setSearchQuery('');
                setSearchOpen(false);
              }
            }}
            autoFocus
          />
        ) : null}
        {/* Search stays behind the icon — clicking it reveals the input
            (cc-switch's search toggle). */}
        <button
          type="button"
          className={sc(`provider-preset-tool${searchOpen || searchQuery.trim() ? ' is-on' : ''}`)}
          onClick={() => {
            setSearchOpen((v) => !v);
            if (searchOpen) setSearchQuery('');
          }}
          title="搜索服务商 (Ctrl+F)"
          aria-label="搜索服务商"
        >
          <Icon name="search" size={15} />
        </button>
        <button
          type="button"
          className={sc(`provider-preset-tool${sortMode === 'name' ? ' is-on' : ''}`)}
          onClick={() => setSortMode((m) => (m === 'original' ? 'name' : 'original'))}
          title={sortMode === 'name' ? '恢复原始顺序' : '按名称排序'}
          aria-label="排序"
        >
          <Icon name="arrow-up" size={13} />
        </button>
      </div>

      {presets === null ? (
        <div ref={skeletonRef} className={sc('provider-preset-grid')} role="status" aria-label="加载预设供应商">
          {Array.from({ length: skeletonCount }, (_, i) => (
            <div key={i} className={sc('provider-preset-btn')} aria-hidden>
              <Skeleton variant="circle" height={26} delay={i * 40} />
              <Skeleton height={11} width="70%" delay={i * 40 + 30} />
            </div>
          ))}
        </div>
      ) : presets.length > 0 ? (
        <div className={sc('provider-preset-grid')}>
          <button
            type="button"
            className={sc(`provider-preset-btn${selectedPresetId === 'custom' ? ' is-selected' : ''}`)}
            onClick={() => onPresetChange('custom')}
          >
            <span className={sc('provider-preset-btn-glyph')} aria-hidden />
            <span className={sc('provider-preset-btn-name')}>自定义</span>
          </button>
          {visible && visible.length === 0 ? (
            <span className={sc('provider-preset-empty')}>没有匹配的服务商</span>
          ) : null}
          {visible
            ? visible.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={sc(`provider-preset-btn${selectedPresetId === p.id ? ' is-selected' : ''}`)}
                  onClick={() => onPresetChange(p.id, p)}
                  title={categoryHint(p.category)}
                >
                  <span className={sc('provider-preset-btn-glyph')} aria-hidden>
                    <ProviderIcon icon={p.icon} name={p.name} color={p.iconColor} size={24} />
                  </span>
                  <span className={sc('provider-preset-btn-name')}>{p.name}</span>
                </button>
              ))
            : null}
        </div>
      ) : null}

      <p className={sc('provider-preset-hint')}>{categoryHint(category)}</p>
    </div>
  );
}

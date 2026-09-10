// Per-platform traffic chart — echarts grouped bars (入站 / 出站 / 失败) on
// echarts/core, same tree-shaken setup as the memory panel's graph. Renders
// only when at least one platform has traffic; colours are --dsw-* tokens.
import { useEffect, useMemo, useRef } from 'react';
import * as echarts from 'echarts/core';
import { BarChart } from 'echarts/charts';
import { GridComponent, LegendComponent, TooltipComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import type { EChartsType } from 'echarts/core';
import type { GatewayPlatformMetrics } from '@renderer/apis/gateway';
import { platformMeta } from './platform';

echarts.use([BarChart, GridComponent, LegendComponent, TooltipComponent, CanvasRenderer]);

interface Props {
  metrics: Record<string, GatewayPlatformMetrics>;
}

/** Theme colours read once per mount — every hue is a dsw token. */
function useChartColors(): Record<string, string> {
  return useMemo(() => {
    const s = getComputedStyle(document.documentElement);
    const v = (name: string, fb: string): string => s.getPropertyValue(name).trim() || fb;
    return {
      accent: v('--dsw-alias-state-business-primary', '#2f6bff'),
      ok: v('--dsw-alias-state-success-primary', '#18a058'),
      danger: v('--dsw-alias-state-error-primary', '#d03050'),
      label: v('--dsw-alias-label-tertiary', '#8a8a8e'),
      split: v('--dsw-alias-border-l1', 'rgba(0,0,0,0.06)'),
      surface: v('--dsw-static-neutral-00', '#ffffff'),
    };
  }, []);
}

/** Traffic bars. Empty/zero metrics are the caller's empty state. */
export function GatewayMetricsChart({ metrics }: Props): React.JSX.Element {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<EChartsType | null>(null);
  const lastSignatureRef = useRef<string | null>(null);
  const colors = useChartColors();

  const platforms = useMemo(
    () =>
      Object.entries(metrics)
        .filter(([, m]) => (m?.inbound ?? 0) + (m?.outbound ?? 0) + (m?.failed ?? 0) > 0)
        .map(([p]) => p),
    [metrics]
  );

  // Scalar signature of the plotted data — react-query hands a fresh object
  // every poll; only a real value change may touch the chart.
  const signature = useMemo(
    () =>
      platforms
        .map((p) => `${p}:${metrics[p]?.inbound ?? 0},${metrics[p]?.outbound ?? 0},${metrics[p]?.failed ?? 0}`)
        .join('|'),
    [platforms, metrics]
  );

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const chart = echarts.init(host);
    chartRef.current = chart;
    const ro = new ResizeObserver(() => chart.resize());
    ro.observe(host);
    return () => {
      ro.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    if (signature === lastSignatureRef.current) return;
    lastSignatureRef.current = signature;
    chart.setOption(
      {
        legend: {
          top: 0,
          right: 0,
          icon: 'circle',
          itemWidth: 8,
          itemHeight: 8,
          textStyle: { color: colors.label, fontSize: 11 },
        },
        grid: { left: 8, right: 8, top: 28, bottom: 0, containLabel: true },
        tooltip: {
          confine: true,
          trigger: 'axis',
          backgroundColor: colors.surface,
          borderWidth: 1,
          borderColor: colors.split,
          textStyle: { color: colors.label, fontSize: 12 },
        },
        xAxis: {
          type: 'category',
          data: platforms,
          axisLine: { lineStyle: { color: colors.split } },
          axisTick: { show: false },
          axisLabel: {
            color: colors.label,
            fontSize: 11,
            interval: 0,
            formatter: (v: string) => platformMeta(v).label,
          },
        },
        yAxis: {
          type: 'value',
          minInterval: 1,
          axisLabel: { color: colors.label, fontSize: 11 },
          splitLine: { lineStyle: { color: colors.split } },
        },
        series: [
          {
            name: '入站',
            type: 'bar',
            data: platforms.map((p) => metrics[p]?.inbound ?? 0),
            itemStyle: { color: colors.accent, borderRadius: [3, 3, 0, 0] },
            barMaxWidth: 18,
          },
          {
            name: '出站',
            type: 'bar',
            data: platforms.map((p) => metrics[p]?.outbound ?? 0),
            itemStyle: { color: colors.ok, borderRadius: [3, 3, 0, 0] },
            barMaxWidth: 18,
          },
          {
            name: '失败',
            type: 'bar',
            data: platforms.map((p) => metrics[p]?.failed ?? 0),
            itemStyle: { color: colors.danger, borderRadius: [3, 3, 0, 0] },
            barMaxWidth: 18,
          },
        ],
      },
      { notMerge: true }
    );
  }, [signature, platforms, metrics, colors]);

  return <div ref={hostRef} style={{ width: '100%', height: '100%', minHeight: 200 }} />;
}

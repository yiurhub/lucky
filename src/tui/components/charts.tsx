import React from "react";
import { Box, Text } from "ink";

// Unicode block characters for terminal charts
const BLOCKS = [" ", "\u2581", "\u2582", "\u2583", "\u2584", "\u2585", "\u2586", "\u2587", "\u2588"];
const BAR_CHARS = ["\u258F", "\u258E", "\u258D", "\u258C", "\u258B", "\u258A", "\u2589", "\u2588"];
const COLORS = ["cyan", "green", "yellow", "blue", "magenta", "red"] as const;

interface BarChartData {
  label: string;
  value: number;
  color?: string;
}

interface LineChartData {
  labels: string[];
  series: { name: string; data: number[]; color?: string }[];
}

interface PieSlice {
  label: string;
  value: number;
  color?: string;
}

/**
 * Terminal bar chart using block characters
 */
export const BarChart: React.FC<{
  data: BarChartData[];
  title?: string;
  width?: number;
  maxHeight?: number;
}> = ({ data, title, width = 40, maxHeight = 10 }) => {
  const maxVal = Math.max(...data.map((d) => d.value), 1);
  const barWidth = Math.max(2, Math.floor((width - 10) / data.length));

  return (
    <Box flexDirection="column" marginY={1}>
      {title && (
        <Text bold color="cyan">
          {"\u25A0"} {title}
        </Text>
      )}
      <Box flexDirection="column" marginLeft={2}>
        {data.map((d, i) => {
          const pct = d.value / maxVal;
          const filled = Math.max(1, Math.round(pct * maxHeight));
          const bar = BAR_CHARS[7].repeat(filled);
          const color = d.color || COLORS[i % COLORS.length];
          return (
            <Box key={d.label} marginY={0}>
              <Text dimColor>{d.label.padEnd(8)}</Text>
              <Text color={color}>{bar}</Text>
              <Text> {d.value}</Text>
            </Box>
          );
        })}
      </Box>
      {/* X-axis */}
      <Box marginLeft={10}>
        <Text dimColor>{"\u2514"}{"\u2500".repeat(width - 10)}</Text>
      </Box>
    </Box>
  );
};

/**
 * Terminal line chart using dot characters and connectors
 */
export const LineChart: React.FC<{
  data: LineChartData;
  title?: string;
  width?: number;
  height?: number;
}> = ({ data, title, width = 50, height = 10 }) => {
  const maxVal = Math.max(
    ...data.series.flatMap((s) => s.data),
    1
  );

  // Build chart grid
  const rows: string[] = [];

  for (let y = height - 1; y >= 0; y--) {
    const val = (maxVal * (y + 1)) / height;
    let row = `${val.toFixed(0).padStart(6)} \u2502`;

    for (let x = 0; x < data.labels.length; x++) {
      let char = " ";
      for (let si = 0; si < data.series.length; si++) {
        const dataVal = data.series[si].data[x] || 0;
        const dataY = Math.round((dataVal / maxVal) * height);
        if (dataY - 1 === y) char = "\u25CF"; // dot at data point
        else if (dataY - 1 > y && dataY - 1 < y + 2) char = "\u2502"; // vertical line
      }
      row += char.padStart(Math.floor(width / data.labels.length));
    }
    rows.push(row);
  }

  return (
    <Box flexDirection="column" marginY={1}>
      {title && (
        <Text bold color="cyan">
          {"\u25B3"} {title}
        </Text>
      )}
      {rows.map((row, i) => (
        <Text key={i} dimColor={i < rows.length - 1}>
          {row}
        </Text>
      ))}
      {/* X-axis */}
      <Text dimColor>
        {" ".repeat(7)} {"\u2514"}{"\u2500".repeat(width - 7)}
      </Text>
      {/* Labels */}
      <Text dimColor>
        {" ".repeat(7)}{" "}
        {data.labels.map((l) => l.padEnd(Math.floor(width / data.labels.length))).join("")}
      </Text>
      {/* Legend */}
      <Box marginTop={1}>
        {data.series.map((s, i) => (
          <Box key={s.name} marginRight={2}>
            <Text color={s.color || COLORS[i % COLORS.length]}>
              {"\u25CF"} {s.name}
            </Text>
          </Box>
        ))}
      </Box>
    </Box>
  );
};

/**
 * Terminal pie chart using proportional segments
 */
export const PieChart: React.FC<{
  data: PieSlice[];
  title?: string;
  size?: number;
}> = ({ data, title, size = 8 }) => {
  const total = data.reduce((sum, d) => sum + d.value, 0);
  if (total === 0) return null;

  let cumulative = 0;
  const slices = data.map((d, i) => {
    const start = cumulative;
    cumulative += d.value / total;
    return { ...d, start, end: cumulative, color: d.color || COLORS[i % COLORS.length] };
  });

  // Generate simple pie representation
  const chars = "\u25D0\u25D1\u25D2\u25D3\u25D4\u25D5\u25D6\u25D7\u25CF\u25CB\u25CE\u25C9";
  const segments = slices.map((s, i) => {
    const pct = Math.round((s.end - s.start) * 100);
    const filled = Math.round((s.end - s.start) * chars.length);
    return chars.slice(i, i + Math.max(1, filled));
  });

  return (
    <Box flexDirection="column" marginY={1}>
      {title && (
        <Text bold color="cyan">
          {"\u25D4"} {title}
        </Text>
      )}
      <Box marginLeft={2} marginY={1}>
        {segments.map((seg, i) => (
          <Text key={i} color={slices[i].color} bold>
            {seg}
          </Text>
        ))}
      </Box>
      {/* Legend */}
      <Box flexDirection="column" marginLeft={2}>
        {slices.map((s, i) => (
          <Box key={i} marginY={0}>
            <Text color={s.color} bold>
              {"\u2588"} {s.label}:
            </Text>
            <Text> {s.value} ({Math.round((s.end - s.start) * 100)}%)</Text>
          </Box>
        ))}
      </Box>
    </Box>
  );
};

/**
 * Sparkline - mini line chart fitting in one line
 */
export const Sparkline: React.FC<{
  data: number[];
  color?: string;
  width?: number;
}> = ({ data, color = "cyan", width = 30 }) => {
  const max = Math.max(...data, 1);
  const min = Math.min(...data, 0);
  const range = max - min || 1;

  const normalized = data.map((v) => Math.round(((v - min) / range) * (BLOCKS.length - 1)));
  const chars = normalized.map((n) => BLOCKS[Math.max(0, Math.min(n, BLOCKS.length - 1))]);

  // Sample to fit width
  const step = Math.max(1, Math.ceil(chars.length / width));
  const sampled = chars.filter((_, i) => i % step === 0);

  return (
    <Box>
      <Text dimColor>{min}</Text>
      <Text color={color}>{sampled.join("")}</Text>
      <Text dimColor>{max}</Text>
    </Box>
  );
};

/**
 * Status bar gauge widget
 */
export const Gauge: React.FC<{
  value: number;
  max: number;
  label?: string;
  color?: string;
  width?: number;
}> = ({ value, max, label, color = "green", width = 20 }) => {
  const pct = Math.max(0, Math.min(1, value / max));
  const filled = Math.round(pct * width);
  const bar = "\u2588".repeat(filled) + "\u2591".repeat(width - filled);

  return (
    <Box>
      {label && <Text dimColor>{label}: </Text>}
      <Text color={color}>{bar}</Text>
      <Text> {Math.round(pct * 100)}%</Text>
    </Box>
  );
};

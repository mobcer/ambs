import React from 'react';

interface LatencySparklineProps {
  latenciesMs: number[];
  height?: number;
}

export const LatencySparkline: React.FC<LatencySparklineProps> = ({
  latenciesMs,
  height = 72,
}) => {
  if (latenciesMs.length < 2) {
    return (
      <div
        className="flex items-center justify-center border border-slate-200 bg-slate-50 text-xs text-slate-500 rounded-md"
        style={{ height }}
      >
        Waiting for stream chunks to plot inter-token latency
      </div>
    );
  }

  const width = 560;
  const padX = 6;
  const padY = 8;
  const maxVal = Math.max(...latenciesMs, 50);
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;

  const points = latenciesMs.map((val, idx) => {
    const x = padX + (idx / Math.max(1, latenciesMs.length - 1)) * innerW;
    const y = padY + innerH - (val / maxVal) * innerH;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  const baselineY = (padY + innerH).toFixed(1);
  const areaPoints = `${padX},${baselineY} ${points.join(' ')} ${width - padX},${baselineY}`;

  return (
    <div className="border border-slate-200 bg-white rounded-md p-2">
      <div className="flex items-center justify-between text-xs text-slate-500 mb-1">
        <span>Inter-token latency per chunk</span>
        <span className="font-mono tabular-nums">
          peak {Math.round(maxVal)} ms · {latenciesMs.length + 1} chunks
        </span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full overflow-visible"
        style={{ height }}
        role="img"
        aria-label="Inter-token latency chart"
      >
        <line
          x1={padX}
          y1={padY + innerH / 2}
          x2={width - padX}
          y2={padY + innerH / 2}
          stroke="#e2e8f0"
          strokeDasharray="3 3"
          strokeWidth="1"
        />
        <polygon points={areaPoints} fill="rgba(15, 23, 42, 0.06)" />
        <polyline
          fill="none"
          stroke="#0f172a"
          strokeWidth="1.5"
          strokeLinejoin="round"
          strokeLinecap="round"
          points={points.join(' ')}
        />
      </svg>
    </div>
  );
};

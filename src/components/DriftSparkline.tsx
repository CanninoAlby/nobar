interface DriftSparklineProps {
  values: number[];
  className?: string;
}

export function DriftSparkline({ values, className }: DriftSparklineProps) {
  const width = 128;
  const height = 28;
  const padY = 3;
  const midY = height / 2;
  const maxAbs = Math.max(
    0.5,
    ...values.map((v) => Math.min(3, Math.abs(Number.isFinite(v) ? v : 0))),
  );

  const points =
    values.length > 0
      ? values
          .map((v, idx) => {
            const clamped = Math.max(-3, Math.min(3, Number.isFinite(v) ? v : 0));
            const x =
              values.length === 1
                ? width
                : (idx / (values.length - 1)) * width;
            const y = midY - (clamped / maxAbs) * (midY - padY);
            return `${x.toFixed(1)},${y.toFixed(1)}`;
          })
          .join(" ")
      : `0,${midY} ${width},${midY}`;

  const latest = values.length > 0 ? values[values.length - 1] : 0;
  const absLatest = Math.abs(latest);
  const strokeColor =
    absLatest > 2.0
      ? "#fb7185"
      : absLatest >= 0.3
        ? "#fbbf24"
        : "#34d399";

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      width={width}
      height={height}
      className={className}
      role="img"
      aria-label={`Sync timing chart for the last 32 checks, currently ${latest >= 0 ? "+" : ""}${latest.toFixed(2)} seconds`}
    >
      <title>Sync difference (seconds), last 32 checks</title>
      <line
        x1={0}
        y1={midY}
        x2={width}
        y2={midY}
        stroke="#334155"
        strokeWidth={1}
        strokeDasharray="2 2"
      />
      <polyline
        fill="none"
        stroke={strokeColor}
        strokeWidth={1.75}
        strokeLinejoin="round"
        strokeLinecap="round"
        points={points}
      />
    </svg>
  );
}

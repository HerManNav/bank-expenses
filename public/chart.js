const colors = [
  '#176a54', '#ca7940', '#536ca4', '#956186', '#438488',
  '#9b6b46', '#7d8146', '#7b8dae', '#a76461', '#708175',
];

export const chartColor = index => colors[index % colors.length];

export function drawDonut(canvas, segments, selected) {
  const context = canvas.getContext('2d');
  if (!context) return;
  const center = canvas.width / 2;
  const total = segments.reduce((sum, segment) => sum + segment.cents, 0);
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.lineWidth = center * 0.31;
  let start = -Math.PI / 2;
  for (const [index, segment] of segments.entries()) {
    const length = (segment.cents / total) * Math.PI * 2;
    const gap = segments.length > 1 ? Math.min(0.023, length * 0.16) : 0;
    context.globalAlpha = selected && selected !== segment.name ? 0.32 : 1;
    context.strokeStyle = chartColor(index);
    context.beginPath();
    context.arc(center, center, center * 0.82, start + gap, start + length - gap);
    context.stroke();
    start += length;
  }
  context.globalAlpha = 1;
}

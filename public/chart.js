const colors = [
  '#176a54', '#ca7940', '#536ca4', '#956186', '#438488',
  '#9b6b46', '#7d8146', '#7b8dae', '#a76461', '#708175',
];

export const chartColor = index => colors[index % colors.length];

const groupColors = new Map([
  ['Food & drink', colors[0]], ['Transport', colors[2]], ['Housing & bills', colors[1]],
  ['Shopping', colors[3]], ['Health', colors[4]], ['Entertainment', colors[5]], ['Travel', colors[6]],
  ['Payment services', colors[7]], ['Taxes', colors[8]], ['Needs review', colors[9]],
  ['Technology', '#6740a2'],
]);

export function groupColor(name) {
  const known = groupColors.get(name);
  if (known) return known;
  const index = [...name].reduce((hash, character) => (hash + character.codePointAt(0)) % colors.length, 0);
  return chartColor(index);
}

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
    context.strokeStyle = segment.color ?? chartColor(index);
    context.beginPath();
    context.arc(center, center, center * 0.82, start + gap, start + length - gap);
    context.stroke();
    start += length;
  }
  context.globalAlpha = 1;
}

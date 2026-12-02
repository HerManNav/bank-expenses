const turn = Math.PI * 2;
const ring = 0.81;
const thickness = 0.29;
const emphasis = 0.08;

export function donutSlices(segments) {
  const total = segments.reduce((sum, segment) => sum + segment.cents, 0);
  let start = 0;
  return segments.map(segment => {
    const length = segment.cents / total * turn;
    const gap = segments.length > 1 ? Math.min(0.023, length * 0.16) : 0;
    const slice = {...segment, from: start + gap, to: start + length - gap};
    start += length;
    return slice;
  });
}

export function donutHit(slices, x, y, highlighted) {
  const radius = Math.hypot(x, y);
  const angle = (Math.atan2(y, x) + Math.PI / 2 + turn) % turn;
  return slices.find(slice => {
    const width = thickness + (highlighted === slice.name ? emphasis : 0);
    return Math.abs(radius - ring) <= width / 2 && angle >= slice.from && angle <= slice.to;
  });
}

export function drawDonut(canvas, slices, highlighted) {
  const context = canvas.getContext('2d');
  if (!context) return;
  const center = canvas.width / 2;
  context.clearRect(0, 0, canvas.width, canvas.height);
  for (const slice of slices) {
    const active = highlighted === slice.name;
    context.globalAlpha = highlighted && !active ? 0.36 : 1;
    context.strokeStyle = slice.color;
    context.lineWidth = center * (thickness + (active ? emphasis : 0));
    context.beginPath();
    context.arc(center, center, center * ring, slice.from - Math.PI / 2, slice.to - Math.PI / 2);
    context.stroke();
  }
  context.globalAlpha = 1;
}

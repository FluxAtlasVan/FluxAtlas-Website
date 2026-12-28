// The arrows that show which way a bank moved, on the map and in the report. They show the direction only: every arrow is as
// long as the line that was measured, however far the bank moved.

// A measured line runs from the high ground down. Back is toward its start. Returns the arrow from tail to tip.
export const wayMoved = ([start, end], moved_m) => (moved_m > 0 ? [end, start] : [start, end]);

// The three corners of the head, tip first, and where the shaft ends. In metres, or any units that are equal both ways.
export function arrowHead([tail, tip], length, width) {
  const long = Math.hypot(tip[0] - tail[0], tip[1] - tail[1]) || 1;
  const [x, y] = [(tip[0] - tail[0]) / long, (tip[1] - tail[1]) / long];
  const neck = [tip[0] - x * length, tip[1] - y * length];
  return { neck, corners: [tip, [neck[0] - (y * width) / 2, neck[1] + (x * width) / 2], [neck[0] + (y * width) / 2, neck[1] - (x * width) / 2]] };
}

// Only parser-recognized delimiters separate cells. Keep the original cell
// strings (including padding and escaped pipes) when moving their boundaries.
function editCells(doc, row, index, remove) {
  const text = doc.sliceString(row.from, row.to);
  const separator = row.name === 'TableDelimiter';
  const pipes = separator
    ? Array.from(text.matchAll(/\|/g), match => match.index)
    : row.getChildren('TableDelimiter').map(pipe => pipe.from - row.from);
  const cells = [];
  let start = 0;
  for (const pipe of pipes) {
    cells.push(text.slice(start, pipe));
    start = pipe + 1;
  }
  cells.push(text.slice(start));
  let left = '', right = '';
  if (pipes.length && !cells[0].trim()) left = cells.shift() + '|';
  if (pipes.length && !cells.at(-1).trim()) right = '|' + cells.pop();
  if (remove) {
    if (index >= cells.length) return null;
    cells.splice(index, 1);
  } else {
    while (cells.length < index) cells.push('   ');
    cells.splice(index, 0, separator ? ' --- ' : '   ');
  }
  // Empty edge cells need an outer pipe. A single remaining column needs
  // explicit borders too, otherwise its separator can become a Setext heading.
  if (!cells.length) cells.push('   ');
  // A newly exposed first cell could start with a heading or list marker.
  if (index === 0 || cells.length === 1 || !cells[0].trim()) left ||= '|';
  if (cells.length === 1 || !cells.at(-1).trim()) right ||= '|';
  const updated = left + cells.join('|') + right;
  // Keep selections in untouched cells attached to their original text.
  let first = 0, end = text.length, tail = updated.length;
  while (first < end && text[first] === updated[first]) first++;
  while (end > first && tail > first && text[end - 1] === updated[tail - 1]) { end--; tail--; }
  return { from: row.from + first, to: row.from + end, insert: updated.slice(first, tail) };
}

function editColumn(doc, table, index, remove) {
  const changes = [];
  for (let row = table.firstChild; row; row = row.nextSibling) {
    if (!['TableHeader', 'TableDelimiter', 'TableRow'].includes(row.name)) continue;
    const change = editCells(doc, row, index, remove);
    if (change) changes.push(change);
  }
  return changes;
}

export function tableEdits(doc, { table, separator, column, width, line }) {
  const divider = doc.lineAt(separator.from);
  const body = line.number > divider.number;
  const prefix = doc.sliceString(divider.from, separator.from);
  const blank = () => prefix + '|' + '   |'.repeat(width);
  const commands = [];
  function add(id, label, changes) {
    commands.push({ id: 'table-' + id, label, changes, checked: null });
  }
  if (body) add('row-above', 'Insert row above', () => ({ from: line.from, insert: blank() + '\n' }));
  add('row-below', 'Insert row below', () => ({
    from: body ? line.to : divider.to, insert: '\n' + blank(),
  }));
  add('column-left', 'Insert column left', () => editColumn(doc, table, column, false));
  add('column-right', 'Insert column right', () => editColumn(doc, table, column + 1, false));
  if (body) add('delete-row', 'Delete row', () => line.to < doc.length
    ? { from: line.from, to: line.to + 1 }
    : { from: line.from - 1, to: line.to });
  if (width > 1) add('delete-column', 'Delete column', () => editColumn(doc, table, column, true));
  return commands;
}

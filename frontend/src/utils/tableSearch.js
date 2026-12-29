// Table search shared by the schedule pages. getCells returns the values a row shows.
// Keeps rows holding the exact phrase in one cell; if there are none, rows holding every word of it.
export function searchRows(rows, query, getCells) {
  const phrase = String(query || '').trim().toLowerCase().replace(/\s+/g, ' ');

  if (!phrase) {
    return rows;
  }

  const entries = rows.map((row) => ({
    row,
    text: getCells(row).filter(Boolean).join('\n').toLowerCase(),
  }));
  const exact = entries.filter((entry) => entry.text.includes(phrase));
  const words = phrase.split(' ');
  const found = exact.length
    ? exact
    : entries.filter((entry) => words.every((word) => entry.text.includes(word)));

  return found.map((entry) => entry.row);
}

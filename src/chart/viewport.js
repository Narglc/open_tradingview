// Anchor the range to an overlapping candle so prepending history doesn't
// shift a user's view. Preserve fractional edges and the space past the last bar.
export function restoreRange(range, previous, next, nextIndex) {
  if (!range || !next.length || !previous.length) return null
  const width = range.to - range.from
  const last = previous.length - 1
  const follow = range.to >= last && next.at(-1).time >= previous[last].time
  if (follow) {
    const to = next.length - 1 + range.to - last
    return { from: to - width, to }
  }
  const anchor = Math.max(0, Math.min(last, Math.round(range.from)))
  const matching = nextIndex.get(previous[anchor].time)
  if (matching !== undefined) {
    const from = range.from + matching - anchor
    return { from, to: from + width }
  }
  // A truncated page may retain the right side of the view only.
  for (let i = Math.max(0, Math.ceil(range.from)); i <= Math.min(last, Math.floor(range.to)); i++) {
    const j = nextIndex.get(previous[i].time)
    if (j !== undefined) return { from: range.from + j - i, to: range.to + j - i }
  }
  const to = next.length - 1
  return { from: to - width, to }
}

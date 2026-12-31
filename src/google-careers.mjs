export const GOOGLE_CAREERS = 'https://www.google.com/about/careers/applications/jobs/results/'
const GOOGLE_POSTING_ID = /^\d{1,24}$/u
const GOOGLE_POSTING_PATH = /^(\d{1,24})-([a-z0-9][a-z0-9-]{0,180})$/u

export function googlePostingUrl(id, path) {
  return typeof id === 'string' && GOOGLE_POSTING_ID.test(id) && GOOGLE_POSTING_PATH.exec(path)?.[1] === id
    ? GOOGLE_CAREERS + path : ''
}

export function googleSearchPage(html) {
  // Google renders these postings in the page and embeds the listing data as JSON.
  // Read only the JSON argument from its expected script shape and verify its links against the visible anchors.
  const data = /<script\b[^>]*>\s*AF_initDataCallback\(\{key: 'ds:1', hash: '\d+', data:(\[[\s\S]*?\]), sideChannel: \{\}\}\);\s*<\/script>/u.exec(html)?.[1]
  if (!data) return null
  let payload
  try { payload = JSON.parse(data) } catch { return null }
  const [rawRows, , total] = Array.isArray(payload) ? payload : []
  const rows = rawRows === null && total === 0 ? [] : rawRows
  if (!Array.isArray(rows) || !Number.isSafeInteger(total) || total < 0) return null
  const links = new Map(Array.from(html.matchAll(/<a\b[^>]*?\shref="(?:jobs\/results\/|\/about\/careers\/applications\/jobs\/results\/|https:\/\/www\.google\.com\/about\/careers\/applications\/jobs\/results\/)((\d{1,24})-[a-z0-9][a-z0-9-]{0,180})(?:\?[^"]*)?"/gu),
    match => [match[2], match[1]]))
  let rejected = 0
  const postings = []
  for (const row of rows) {
    if (!Array.isArray(row) || typeof row[7] !== 'string') {
      rejected += 1
      continue
    }
    if (row[7] !== 'Google') continue
    const [id, title] = row
    const path = links.get(id)
    if (!googlePostingUrl(id, path) || typeof title !== 'string' || !title.trim()) {
      rejected += 1
      continue
    }
    const locations = Array.isArray(row[9]) ? row[9] : []
    postings.push({
      id, title, path,
      location: [...new Set(locations.map(place => Array.isArray(place) && typeof place[0] === 'string' ? place[0].trim() : '').filter(Boolean))].join(' / '),
      sections: [row[10]?.[1], row[3]?.[1], row[4]?.[1]],
    })
  }
  const nextAnchor = /<a\b[^>]*\saria-label=(["'])Go to next page\1[^>]*>/u.exec(html)?.[0];
  const next = nextAnchor && /\shref=(["'])(.*?)\1/u.exec(nextAnchor)?.[2];
  const nextUrl = next ? URL.parse(next.replaceAll('&amp;', '&'), GOOGLE_CAREERS) : null;
  const nextPage = nextUrl && nextUrl.origin + nextUrl.pathname === GOOGLE_CAREERS
    ? Number(nextUrl.searchParams.get('page')) : 0;
  return { postings, nextPage, total, rowCount: rows.length, rejected };
}

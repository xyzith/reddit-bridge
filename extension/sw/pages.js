export const GROUP_TITLE = 'reddit 研究';
const REDDIT_URL = /^https:\/\/www\.reddit\.com\//;
const SORTS = new Set(['hot', 'new', 'top', 'rising', 'best', 'controversial']);

export const isRedditUrl = (url) => typeof url === 'string' && REDDIT_URL.test(url);

export function pageKind(url) {
  if (!isRedditUrl(url)) return null;
  const parts = new URL(url).pathname.split('/').filter(Boolean);
  if (parts[0] === 'r' && parts[2] === 'comments' && parts[3]) return 'thread';
  if (parts.length === 0 || (parts.length === 1 && (parts[0] === 'search' || SORTS.has(parts[0])))) return 'listing';
  if (parts[0] === 'r' && parts[1] && parts.length <= 3) {
    return !parts[2] || parts[2] === 'search' || SORTS.has(parts[2]) ? 'listing' : null;
  }
  return null;
}

export function badgeText(queued) {
  const n = Number(queued) || 0;
  if (n <= 0) return '';
  return n > 99 ? '99+' : String(n);
}

export const jobCompleted = (job) => !!job && job.total > 0 && job.saved >= job.total;

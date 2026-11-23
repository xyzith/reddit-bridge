(() => {
  const ORIGIN = 'https://www.reddit.com';
  const BODY_PREVIEW_CHARS = 600;

  const abs = (href) => {
    if (!href) return '';
    try { return new URL(href, ORIGIN).href; } catch { return href; }
  };

  function inlineMd(node) {
    let out = '';
    for (const child of node.childNodes) out += nodeMd(child, 0);
    return out;
  }

  function listMd(list, depth, ordered) {
    let n = 0;
    let out = '';
    for (const li of list.children) {
      if (li.tagName !== 'LI') continue;
      n += 1;
      const bullet = ordered ? `${n}.` : '-';
      const nested = [];
      let text = '';
      for (const child of li.childNodes) {
        if (child.nodeType === 1 && (child.tagName === 'UL' || child.tagName === 'OL')) nested.push(child);
        else text += nodeMd(child, depth);
      }
      out += `${'  '.repeat(depth)}${bullet} ${text.trim().replace(/\n+/g, ' ')}\n`;
      for (const sub of nested) out += listMd(sub, depth + 1, sub.tagName === 'OL');
    }
    return out;
  }

  function nodeMd(node, depth) {
    if (node.nodeType === 3) return node.nodeValue.replace(/\s+/g, ' ');
    if (node.nodeType !== 1) return '';
    const tag = node.tagName;
    switch (tag) {
      case 'BR': return '\n';
      case 'P': return `\n\n${inlineMd(node).trim()}\n\n`;
      case 'H1': case 'H2': case 'H3': case 'H4': case 'H5': case 'H6':
        return `\n\n${'#'.repeat(Number(tag[1]) + 2)} ${inlineMd(node).trim()}\n\n`;
      case 'STRONG': case 'B': return `**${inlineMd(node).trim()}**`;
      case 'EM': case 'I': return `*${inlineMd(node).trim()}*`;
      case 'DEL': case 'S': return `~~${inlineMd(node).trim()}~~`;
      case 'CODE': return node.closest('pre') ? node.textContent : `\`${node.textContent}\``;
      case 'PRE': return `\n\n\`\`\`\n${node.textContent.replace(/\n$/, '')}\n\`\`\`\n\n`;
      case 'A': {
        const text = inlineMd(node).trim();
        const href = abs(node.getAttribute('href'));
        return href && text !== href ? `[${text}](${href})` : text || href;
      }
      case 'IMG': return node.getAttribute('src') ? `![](${node.getAttribute('src')})` : '';
      case 'UL': case 'OL': return `\n\n${listMd(node, depth, tag === 'OL')}\n`;
      case 'BLOCKQUOTE':
        return `\n\n${inlineMd(node).trim().split('\n').map((l) => `> ${l}`).join('\n')}\n\n`;
      case 'HR': return '\n\n---\n\n';
      case 'TABLE': {
        const rows = [...node.querySelectorAll('tr')].map((tr) =>
          `| ${[...tr.children].map((c) => inlineMd(c).trim().replace(/\|/g, '\\|')).join(' | ')} |`);
        if (rows.length > 1) {
          const cols = node.querySelector('tr').children.length;
          rows.splice(1, 0, `|${' --- |'.repeat(cols)}`);
        }
        return `\n\n${rows.join('\n')}\n\n`;
      }
      case 'SCRIPT': case 'STYLE': case 'BUTTON': case 'SVG': return '';
      default: return inlineMd(node);
    }
  }

  const toMd = (el) => (el ? inlineMd(el).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim() : '');

  const attr = (el, name) => (el && el.getAttribute(name)) || '';
  const fmtTime = (iso) => (iso ? iso.slice(0, 16).replace('T', ' ') + 'Z' : '');

  function postMeta(post) {
    return {
      id: attr(post, 'id').replace(/^t3_/, ''),
      title: attr(post, 'post-title'),
      author: attr(post, 'author') || '[deleted]',
      score: Number(attr(post, 'score')) || 0,
      comments: Number(attr(post, 'comment-count')) || 0,
      created: attr(post, 'created-timestamp'),
      sub: attr(post, 'subreddit-name') || attr(post, 'subreddit-prefixed-name').replace(/^r\//, ''),
      url: abs(attr(post, 'permalink')),
      link: attr(post, 'domain').startsWith('self.') ? '' : attr(post, 'content-href'),
      flair: (post.querySelector('shreddit-post-flair')?.textContent || '').replace(/\s+/g, ' ').trim(),
    };
  }

  function extractThread(doc, pageUrl) {
    const post = doc.querySelector('shreddit-post');
    if (!post) throw new Error('找不到貼文元素（reddit 版面可能改了）');
    const meta = postMeta(post);
    const wantedId = (pageUrl.match(/\/comments\/([A-Za-z0-9]+)/) || [])[1];
    if (wantedId && meta.id && wantedId !== meta.id) throw new Error('頁面還沒換成這篇討論串');
    const body = toMd(post.querySelector('[slot="text-body"]'));
    const comments = [...doc.querySelectorAll('shreddit-comment')].map((c) => {
      const thingid = attr(c, 'thingid');
      return {
        depth: Number(attr(c, 'depth')) || 0,
        author: attr(c, 'author') || '[deleted]',
        score: attr(c, 'score'),
        created: attr(c, 'created'),
        body: toMd(doc.getElementById(`${thingid}-comment-rtjson-content`)) || '[removed]',
      };
    });

    const lines = [
      `# ${meta.title}`,
      '',
      `- source: ${meta.url || pageUrl}`,
      `- r/${meta.sub} · u/${meta.author} · ${meta.score} points · ${fmtTime(meta.created)}`,
    ];
    if (meta.flair) lines.push(`- flair: ${meta.flair}`);
    if (meta.link) lines.push(`- link: ${meta.link}`);
    lines.push(`- comments captured: ${comments.length} / ${meta.comments}`, '');
    if (body) lines.push(body, '');
    lines.push('## Comments', '');
    for (const c of comments) {
      const pad = '  '.repeat(c.depth);
      lines.push(`${pad}- **u/${c.author}** (${c.score} pts, ${fmtTime(c.created)})`);
      for (const l of c.body.split('\n')) lines.push(l ? `${pad}  ${l}` : '');
    }
    return { kind: 'thread', sub: meta.sub, id: meta.id, url: meta.url || pageUrl, title: meta.title, markdown: lines.join('\n') + '\n' };
  }

  function searchResultCard(a) {
    for (let el = a.parentElement; el && el !== a.ownerDocument.body; el = el.parentElement) {
      if (el.querySelector('faceplate-timeago') && el.querySelectorAll('faceplate-number').length >= 2) return el;
    }
    return null;
  }

  function trackedAuthor(card) {
    for (const t of card.querySelectorAll('[data-faceplate-tracking-context]')) {
      try {
        const name = JSON.parse(t.getAttribute('data-faceplate-tracking-context')).profile?.name;
        if (name) return name;
      } catch {}
    }
    return '';
  }

  function searchItems(doc) {
    const seen = new Map();
    for (const a of doc.querySelectorAll('a[data-testid="post-title"][href*="/comments/"]')) {
      const url = abs(a.getAttribute('href')).split(/[?#]/)[0];
      const m = url.match(/^https:\/\/www\.reddit\.com\/r\/([^/]+)\/comments\/([A-Za-z0-9]+)/);
      if (!m || seen.has(m[2])) continue;
      const card = searchResultCard(a);
      const [score, comments] = card ? [...card.querySelectorAll('faceplate-number')].map((n) => Number(attr(n, 'number')) || 0) : [0, 0];
      seen.set(m[2], {
        id: m[2],
        title: attr(a, 'aria-label') || a.textContent.replace(/\s+/g, ' ').trim(),
        author: card ? trackedAuthor(card) : '',
        score, comments,
        created: card ? attr(card.querySelector('faceplate-timeago'), 'ts') : '',
        sub: m[1], url, link: '', flair: '', body: '',
      });
    }
    return [...seen.values()];
  }

  function extractListing(doc, pageUrl) {
    let items = [...doc.querySelectorAll('shreddit-post')].map((post) => {
      const meta = postMeta(post);
      const preview = (post.querySelector('[slot="text-body"]')?.textContent || '')
        .replace(/\s+/g, ' ').trim().slice(0, BODY_PREVIEW_CHARS);
      return { ...meta, body: preview };
    });
    if (!items.length && new URL(pageUrl).pathname.split('/').includes('search')) items = searchItems(doc);
    if (!items.length) throw new Error('這頁沒有找到任何貼文');
    const sub = (pageUrl.match(/\/r\/([^/?#]+)/) || [])[1] || 'reddit';
    const lines = [`# r/${sub} listing`, '', `- source: ${pageUrl}`, `- posts: ${items.length}`, ''];
    for (const it of items) {
      lines.push(`- **${it.title}** — r/${it.sub} · ${it.score} pts · ${it.comments} comments · ${fmtTime(it.created)}`);
      lines.push(`  ${it.url}`);
      if (it.link) lines.push(`  link: ${it.link}`);
    }
    return { kind: 'listing', sub, id: '', url: pageUrl, title: `r/${sub} listing`, markdown: lines.join('\n') + '\n', items };
  }

  function extractPage(doc, pageUrl) {
    return new URL(pageUrl).pathname.includes('/comments/')
      ? extractThread(doc, pageUrl)
      : extractListing(doc, pageUrl);
  }

  globalThis.redditExport = { extractPage };

  if (typeof chrome === 'undefined' || !chrome.runtime?.onMessage) return;

  function toast(text, ok) {
    const el = document.createElement('div');
    el.textContent = text;
    el.style.cssText = `position:fixed;z-index:2147483647;right:16px;bottom:16px;max-width:420px;
      padding:10px 14px;border-radius:8px;font:13px/1.4 system-ui,sans-serif;color:#fff;
      background:${ok ? '#2e7d32' : '#c62828'};box-shadow:0 4px 12px rgba(0,0,0,.3)`;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), ok ? 3000 : 8000);
  }

  function rawPayload() {
    return {
      kind: 'raw', sub: (location.pathname.match(/\/r\/([^/]+)/) || [])[1] || 'reddit', id: '',
      url: location.href, title: document.title, markdown: document.documentElement.outerHTML,
    };
  }

  const LOAD_MORE_ROUNDS = 2;
  const LOAD_MORE_TIMEOUT_MS = 8000;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const postCount = () => document.querySelectorAll('shreddit-post').length;

  async function loadMorePosts() {
    const start = postCount();
    let result = 'no-partial';
    for (let round = 0; round < LOAD_MORE_ROUNDS; round++) {
      if (!document.querySelector('faceplate-partial[slot="load-after"]')) break;
      const before = postCount();
      delete document.documentElement.dataset.redditBridgeLoadMore;
      window.dispatchEvent(new Event('reddit-bridge:load-more'));
      await sleep(50);
      result = document.documentElement.dataset.redditBridgeLoadMore || 'no-main-script';
      if (!result.startsWith('called:')) break;
      const deadline = Date.now() + LOAD_MORE_TIMEOUT_MS;
      while (postCount() <= before && Date.now() < deadline) await sleep(250);
      if (postCount() <= before) {
        result += ' (timeout)';
        break;
      }
    }
    return `${result}, posts ${start}→${postCount()}`;
  }

  async function extractWithMore() {
    if (new URL(location.href).pathname.includes('/comments/')) return extractPage(document, location.href);
    const note = await loadMorePosts();
    const payload = extractPage(document, location.href);
    payload.markdown = payload.markdown.replace(/(- posts: \d+\n)/, `$1- load-more: ${note}\n`);
    return payload;
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'reddit-bridge/toast') {
      toast(msg.text, msg.ok);
      sendResponse({ ok: true });
      return;
    }
    if (msg?.type !== 'reddit-bridge/extract') return;
    (msg.raw ? Promise.resolve(rawPayload()) : extractWithMore())
      .then((payload) => sendResponse({ ok: true, payload }))
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  });
})();

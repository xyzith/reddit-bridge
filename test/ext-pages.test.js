import assert from 'node:assert/strict';
import { test } from 'node:test';
import { badgeText, isRedditUrl, jobCompleted, pageKind } from '../extension/sw/pages.js';

test('isRedditUrl accepts only https www.reddit.com', () => {
  assert.equal(isRedditUrl('https://www.reddit.com/r/x/'), true);
  assert.equal(isRedditUrl('https://old.reddit.com/r/x/'), false);
  assert.equal(isRedditUrl('http://www.reddit.com/r/x/'), false);
  assert.equal(isRedditUrl('https://www.reddit.com.evil.io/'), false);
  assert.equal(isRedditUrl(undefined), false);
});

test('pageKind classifies threads, listings and everything else', () => {
  assert.equal(pageKind('https://www.reddit.com/r/LocalLLaMA/comments/abc123/some_title/'), 'thread');
  assert.equal(pageKind('https://www.reddit.com/r/LocalLLaMA/comments/abc123/t/def456/'), 'thread');
  assert.equal(pageKind('https://www.reddit.com/'), 'listing');
  assert.equal(pageKind('https://www.reddit.com/r/LocalLLaMA/'), 'listing');
  assert.equal(pageKind('https://www.reddit.com/r/LocalLLaMA/top/?t=day'), 'listing');
  assert.equal(pageKind('https://www.reddit.com/r/LocalLLaMA/search/?q=qwen&restrict_sr=1&type=posts'), 'listing');
  assert.equal(pageKind('https://www.reddit.com/search/?q=qwen&type=posts'), 'listing');
  assert.equal(pageKind('https://www.reddit.com/r/LocalLLaMA/wiki/index'), null);
  assert.equal(pageKind('https://www.reddit.com/r/LocalLLaMA/about/'), null);
  assert.equal(pageKind('https://www.reddit.com/user/someone/'), null);
  assert.equal(pageKind('https://www.reddit.com/settings/'), null);
  assert.equal(pageKind('https://example.com/r/x/'), null);
});

test('badgeText hides zero and caps large counts', () => {
  assert.equal(badgeText(0), '');
  assert.equal(badgeText(undefined), '');
  assert.equal(badgeText(7), '7');
  assert.equal(badgeText(99), '99');
  assert.equal(badgeText(150), '99+');
});

test('jobCompleted needs saved to reach a non-zero total', () => {
  assert.equal(jobCompleted(undefined), false);
  assert.equal(jobCompleted({ id: 'j', saved: 0, total: 0 }), false);
  assert.equal(jobCompleted({ id: 'j', saved: 2, total: 3 }), false);
  assert.equal(jobCompleted({ id: 'j', saved: 3, total: 3 }), true);
});

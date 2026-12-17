// @vitest-environment jsdom
/**
 * `sliceBetween` on a browser DOM.
 *
 * The rest of the suite slices with linkedom, the DOM a server-side consumer
 * injects; the reader slices with the browser's. The walk uses only what both
 * get right (`childNodes`, `cloneNode`, `appendChild`), and this file holds it
 * to that on jsdom: the same differential against the 0.2.7 implementation,
 * and the same cost check on a long reply chain.
 */
import { describe, expect, it } from 'vitest';

import { runSliceDifferential, subtreeNodes } from '../helpers/random-tree.js';
import { gmailReplyChain, sliceCosts } from '../helpers/reply-chain.js';

describe('sliceBetween on a browser DOM', () => {
  // Regression: the rewrite must give the 0.2.7 answer in the reader's own
  // DOM too, where a text node, a comment or an attribute could clone
  // differently from linkedom. A disagreement is a bubble that silently gained
  // or lost part of a message. Seeded, so a failure reproduces.
  // jsdom is several times slower than linkedom per case, so fewer cases here;
  // the timeout is a ceiling for a loaded CI runner, not an expectation.
  it('agrees node for node with the 0.2.7 implementation on 3,000 random cases', () => {
    expect(runSliceDifferential(document, 20261204, 150, 20)).toBe(3000);
  }, 60_000);

  // Regression: the 7.5 s freeze was measured in Chromium, where every
  // segment deep-cloned the whole body. Breaks if a slice copies anything that
  // does not end up in it.
  it('copies only the nodes each segment of a long reply chain holds', () => {
    document.body.innerHTML = gmailReplyChain(40);
    const costs = sliceCosts(document.body);
    expect(costs).toHaveLength(40);
    expect(costs.filter((cost) => cost.copiedWholeBody)).toEqual([]);
    expect(costs.map((cost) => cost.cloned)).toEqual(costs.map((cost) => cost.sliceNodes));
    const bodyNodes = subtreeNodes(document.body).length;
    expect(Math.max(...costs.map((cost) => cost.cloned))).toBeLessThan(bodyNodes / 4);
  });
});

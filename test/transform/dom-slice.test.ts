import { describe, expect, it } from 'vitest';

import {
  comparePaths,
  isPathPrefix,
  nodeAtPath,
  pathTo,
  removeFromNodeOnward,
  removeUpToNodeInclusive,
  sliceBetween,
} from '../../src/transform/dom-slice.js';
import { parseBody, squash } from '../helpers/parser.js';
import { runSliceDifferential, subtreeNodes } from '../helpers/random-tree.js';
import { referenceSliceBetween } from '../helpers/reference-slice.js';
import { gmailReplyChain, sliceCosts } from '../helpers/reply-chain.js';

/** The node whose text is exactly `text`, searched breadth-first over childNodes. */
function findByText(root: Element, text: string): Node {
  const queue: Node[] = Array.from(root.childNodes);
  while (queue.length) {
    const node = queue.shift() as Node;
    if ((node.textContent ?? '').trim() === text) return node;
    queue.push(...Array.from(node.childNodes));
  }
  throw new Error(`no node with text ${JSON.stringify(text)}`);
}

describe('pathTo / nodeAtPath', () => {
  // Regression: the whole slice addresses boundaries by path because the caller
  // holds nodes from the original tree while the cutting happens in a clone. If
  // a path does not round-trip, every segment boundary lands on the wrong node
  // and bubbles get someone else's text.
  it('round-trips a deeply nested node through a clone', () => {
    const body = parseBody('<div><p>one</p><p><b>two</b></p></div>');
    const target = findByText(body, 'two');

    const path = pathTo(target, body);
    expect(path).not.toBeNull();

    const copy = body.cloneNode(true) as Element;
    expect(nodeAtPath(copy, path as number[])?.textContent).toBe('two');
  });

  // Regression: an attribution is often a BARE TEXT NODE between two <br>s. A
  // path counting elements instead of childNodes would silently address the
  // wrong node — the one failure mode that produces plausible-looking garbage
  // rather than an error.
  it('indexes text nodes, not just elements', () => {
    const body = parseBody('text<br>after');
    const bare = body.childNodes[0]!;
    expect(bare.nodeType).toBe(3);

    const path = pathTo(bare, body) as number[];
    const copy = body.cloneNode(true) as Element;
    expect(nodeAtPath(copy, path)?.textContent).toBe('text');
  });

  it('returns an empty path for the root itself', () => {
    const body = parseBody('<p>x</p>');
    expect(pathTo(body, body)).toEqual([]);
    expect(nodeAtPath(body, [])).toBe(body);
  });

  // Regression: a boundary from a DIFFERENT document must not resolve to some
  // coincidental node at the same index. Null is what makes the caller skip
  // that cut instead of slicing at a wrong position.
  it('returns null for a node that is not under the root', () => {
    const body = parseBody('<p>x</p>');
    const other = parseBody('<p>y</p>');
    expect(pathTo(findByText(other, 'y'), body)).toBeNull();
  });

  it('returns null for a detached node', () => {
    const body = parseBody('<p>x</p>');
    const orphan = body.ownerDocument!.createElement('span');
    expect(pathTo(orphan, body)).toBeNull();
  });

  it('returns null when the path runs off the end of the tree', () => {
    const body = parseBody('<p>x</p>');
    expect(nodeAtPath(body, [5])).toBeNull();
    expect(nodeAtPath(body, [0, 0, 0, 0])).toBeNull();
  });
});

describe('comparePaths', () => {
  // Regression: this replaces `compareDocumentPosition`, which linkedom answers
  // WRONG for text-node receivers — two text nodes each reported as preceding
  // the other. Boundaries in mail HTML are text nodes more often than not, so a
  // wrong answer here shuffles a thread's bubbles into an arbitrary order with
  // nothing thrown and nothing logged.
  it.each([
    ['an earlier sibling first', [0, 1], [0, 2], -1],
    ['a later sibling last', [3], [1, 9], 1],
    ['equal paths as equal', [1, 4], [1, 4], 0],
    ['an ancestor before its descendant', [2], [2, 0], -1],
    ['a descendant after its ancestor', [2, 0, 7], [2], 1],
  ])('orders %s', (_label, left, right, expected) => {
    expect(Math.sign(comparePaths(left, right))).toBe(expected);
  });

  // Regression: the comparator has to be antisymmetric or `Array.sort` produces
  // an implementation-defined order — the exact failure the linkedom bug caused.
  it('is antisymmetric on every pair', () => {
    // `|| 0` folds `-0` into `0`: negating a zero sign yields `-0`, which is
    // equal to `0` everywhere except in the strict comparison this assertion uses.
    const sign = (value: number): number => Math.sign(value) || 0;
    const paths = [[0], [0, 0], [0, 1], [1], [1, 2, 3], [2]];
    for (const left of paths) {
      for (const right of paths) {
        expect(sign(comparePaths(left, right))).toBe(sign(-comparePaths(right, left)));
      }
    }
  });
});

describe('isPathPrefix', () => {
  // Regression: a boundary nested inside the region a previous boundary already
  // consumed is a duplicate anchor. Missing that containment emits a second
  // segment for one attribution — an empty bubble between two real messages.
  it('reports a strict ancestor', () => {
    expect(isPathPrefix([1], [1, 0, 4])).toBe(true);
  });

  // The other half: containment must be STRICT. A path is not nested inside
  // itself, and a shorter-or-equal path can never be inside a longer region —
  // treating either as nested would drop a real boundary and merge two messages.
  it.each([
    ['an identical path', [1, 0], [1, 0]],
    ['a longer path', [1, 0, 4], [1, 0]],
    ['a sibling branch', [1], [2, 0]],
  ])('rejects %s', (_label, ancestor, descendant) => {
    expect(isPathPrefix(ancestor, descendant)).toBe(false);
  });
});

describe('removeFromNodeOnward', () => {
  // Regression: the cut must keep content that precedes it INSIDE the same
  // ancestor. Removing the ancestor outright is the bug that ate the sender's
  // own message along with the signature sitting after it.
  it('keeps preceding content in a shared ancestor', () => {
    const body = parseBody('<div>keep<br><span>drop</span></div><p>also drop</p>');
    removeFromNodeOnward(findByText(body, 'drop'), body);
    expect(squash(body.innerHTML)).toBe('<div>keep<br></div>');
  });

  it('is a no-op for the root itself', () => {
    const body = parseBody('<p>x</p>');
    removeFromNodeOnward(body, body);
    expect(squash(body.innerHTML)).toBe('<p>x</p>');
  });
});

describe('removeUpToNodeInclusive', () => {
  // Regression: the mirror half — what `Range.setStartAfter` would have done.
  // Content following the cut inside the same ancestor has to survive, or every
  // quoted segment loses its first line.
  it('keeps following content in a shared ancestor', () => {
    const body = parseBody('<p>drop</p><div><span>drop too</span><br>keep</div>');
    removeUpToNodeInclusive(findByText(body, 'drop too'), body);
    expect(squash(body.innerHTML)).toBe('<div><br>keep</div>');
  });

  it('is a no-op for the root itself', () => {
    const body = parseBody('<p>x</p>');
    removeUpToNodeInclusive(body, body);
    expect(squash(body.innerHTML)).toBe('<p>x</p>');
  });
});

describe('sliceBetween', () => {
  // Regression: this is the `Range.cloneContents` replacement. linkedom has no
  // working Range (no `setEnd`, and `cloneContents` throws after
  // `setEndBefore`), so if this drifts the splitter works in a browser and
  // silently returns whole-body bubbles everywhere else.
  it('takes everything before a boundary', () => {
    const body = parseBody('<p>mine</p><div class="attr">On Mon wrote:</div><p>quoted</p>');
    const head = sliceBetween(body, { endBefore: body.querySelector('.attr')! });
    expect(squash(head.innerHTML)).toBe('<p>mine</p>');
  });

  it('takes everything after a boundary', () => {
    const body = parseBody('<p>mine</p><div class="attr">On Mon wrote:</div><p>quoted</p>');
    const tail = sliceBetween(body, { startAfter: body.querySelector('.attr')! });
    expect(squash(tail.innerHTML)).toBe('<p>quoted</p>');
  });

  it('takes the region between two boundaries', () => {
    const body = parseBody(
      '<p>newest</p><div class="a">attr one</div><p>middle</p><div class="b">attr two</div><p>oldest</p>',
    );
    const middle = sliceBetween(body, {
      startAfter: body.querySelector('.a')!,
      endBefore: body.querySelector('.b')!,
    });
    expect(squash(middle.innerHTML)).toBe('<p>middle</p>');
  });

  // Regression: nesting must survive the slice the way cloneContents preserved
  // it. Flattening here would strip the table/list structure out of every
  // quoted message.
  it('preserves ancestor nesting inside the slice', () => {
    const body = parseBody('<div><ul><li>a</li><li>b</li></ul><br>cut</div>');
    const head = sliceBetween(body, { endBefore: findByText(body, 'cut') });
    expect(squash(head.innerHTML)).toBe('<div><ul><li>a</li><li>b</li></ul><br></div>');
  });

  // Regression: slicing must not mutate the caller's document. findBoundaries
  // hands the SAME body to one slice per segment, so a destructive slice would
  // leave every segment after the first reading a progressively emptier tree.
  it('leaves the source document untouched', () => {
    const body = parseBody('<p>one</p><p>two</p>');
    sliceBetween(body, { endBefore: body.querySelector('p:last-child')! });
    expect(squash(body.innerHTML)).toBe('<p>one</p><p>two</p>');
  });

  it('returns the whole content when given no bounds', () => {
    const body = parseBody('<p>all</p>');
    expect(squash(sliceBetween(body).innerHTML)).toBe('<p>all</p>');
  });

  // Regression: an unresolvable boundary must widen the segment, never empty
  // it. Too much text in a bubble is visible and recoverable; a message that
  // silently vanished is neither.
  it('ignores a boundary it cannot locate', () => {
    const body = parseBody('<p>one</p>');
    const foreign = parseBody('<p>elsewhere</p>').querySelector('p')!;
    expect(squash(sliceBetween(body, { endBefore: foreign }).innerHTML)).toBe('<p>one</p>');
    expect(squash(sliceBetween(body, { startAfter: foreign }).innerHTML)).toBe('<p>one</p>');
  });

  // Regression: order matters. Cutting the head first invalidates the path to
  // the tail boundary, which would slice at a wrong node instead of failing.
  it('applies both bounds correctly when they share an ancestor', () => {
    const body = parseBody('<div>a<br>b<br>c<br>d</div>');
    const slice = sliceBetween(body, {
      startAfter: findByText(body, 'a'),
      endBefore: findByText(body, 'd'),
    });
    expect(slice.textContent).toBe('bc');
  });

  // Regression: the root is not a boundary. Nothing of it lies before or after
  // it, so treating it as one could only empty the slice.
  it('ignores the root itself as a boundary', () => {
    const body = parseBody('<p>a</p><p>b</p>');
    expect(squash(sliceBetween(body, { startAfter: body }).innerHTML)).toBe('<p>a</p><p>b</p>');
    expect(squash(sliceBetween(body, { endBefore: body }).innerHTML)).toBe('<p>a</p><p>b</p>');
    const last = body.lastChild!;
    expect(squash(sliceBetween(body, { startAfter: body, endBefore: last }).innerHTML)).toBe(
      '<p>a</p>',
    );
  });

  // Regression: a start at, inside or after the end boundary is ignored and
  // the segment runs from the top to the end, as the subtraction gave it.
  // Honouring it instead would give an empty or inverted segment, and a quoted
  // message would vanish.
  it('ignores a start that does not come before the end', () => {
    const body = parseBody('<p>one</p><div class="end"><b>inside</b></div><p>after</p>');
    const end = body.querySelector('.end')!;
    for (const start of [end, end.firstChild!, end.firstChild!.firstChild!, body.lastChild!]) {
      expect(squash(sliceBetween(body, { startAfter: start, endBefore: end }).innerHTML)).toBe(
        '<p>one</p>',
      );
    }
  });

  // Deliberately kept from 0.2.7, not an ideal: a start that CONTAINS the end
  // has nothing after it that is also before the end, so only empty copies of
  // the start's ancestors come back (a `Range` would return nothing at all;
  // neither has any content, and a segment without content is dropped). Breaks
  // if the slice starts copying the start node itself, or what precedes it.
  it('returns only empty ancestors when the start contains the end (0.2.7 shape)', () => {
    const body = parseBody('<div class="outer">w<p class="s">x<b>end</b>y</p>z</div><p>after</p>');
    const slice = sliceBetween(body, {
      startAfter: body.querySelector('.s')!,
      endBefore: body.querySelector('b')!,
    });
    expect(slice.innerHTML).toBe('<div class="outer"></div>');
  });

  // Regression: an attribution is often a bare text node, and Outlook wraps its
  // quotes in conditional comments. Both must cut exactly, with the nodes in
  // between kept as they are.
  it('cuts at text and comment boundaries', () => {
    const body = parseBody('<div>keep<!--a-->middle<br>more<!--b-->drop</div>');
    const [, open, , , , close] = Array.from(body.firstChild!.childNodes);
    expect(sliceBetween(body, { startAfter: open, endBefore: close }).innerHTML).toBe(
      '<div>middle<br>more</div>',
    );
    expect(sliceBetween(body, { startAfter: body.firstChild!.firstChild }).innerHTML).toBe(
      '<div><!--a-->middle<br>more<!--b-->drop</div>',
    );
  });

  // Regression: bounds at the first and last child, and bounds side by side.
  // An off-by-one at either end of the walk shows up here as a line of
  // someone else's message in a bubble, or a lost first line.
  it('handles bounds at the edges and next to each other', () => {
    const body = parseBody('<p>first</p><p>mid</p><p>last</p><div><i>a</i><i>b</i></div>');
    const [first, mid, last, wrapper] = Array.from(body.childNodes);
    expect(sliceBetween(body, { startAfter: first, endBefore: last }).innerHTML).toBe('<p>mid</p>');
    expect(sliceBetween(body, { startAfter: first, endBefore: mid }).innerHTML).toBe('');
    expect(sliceBetween(body, { endBefore: first }).innerHTML).toBe('');
    expect(sliceBetween(body, { startAfter: wrapper }).innerHTML).toBe('');
    const [a, b] = Array.from(wrapper!.childNodes);
    expect(sliceBetween(body, { startAfter: a, endBefore: b }).innerHTML).toBe('<div></div>');
  });

  // Regression: what is copied is copied whole — attributes in their order,
  // comments, entities. A slice that rebuilt elements from tag names would
  // drop the quote's styling and every link.
  it('copies attributes, comments and text exactly', () => {
    const html =
      '<div class="q" data-x="1 &amp; 2" style="color:red"><!-- c --><a href="https://x.test/?a=1&amp;b=2">t &lt; u</a>cut</div>';
    const body = parseBody(html);
    const cut = body.firstChild!.lastChild!;
    const slice = sliceBetween(body, { endBefore: cut });
    // Against the source's own serialisation: linkedom writes `&` in an
    // attribute unescaped, a browser as `&amp;`.
    expect(slice.innerHTML).toBe(body.innerHTML.replace('</a>cut</div>', '</a></div>'));
    expect(slice.innerHTML).toBe(referenceSliceBetween(body, { endBefore: cut }).innerHTML);
  });

  it('returns an empty slice for an empty root', () => {
    const body = parseBody('');
    const foreign = parseBody('<p>x</p>').firstChild;
    expect(sliceBetween(body).innerHTML).toBe('');
    expect(sliceBetween(body, { startAfter: foreign, endBefore: foreign }).innerHTML).toBe('');
  });
});

describe('sliceBetween against the 0.2.7 implementation', () => {
  // Regression: the slice was rewritten from "clone everything, delete what is
  // outside" to "copy only what is inside", for speed. It must give the same
  // answer for every input, the odd ones included: a case where the two
  // disagree is a bubble that silently gained or lost part of a message.
  // Seeded: a failure names its seed, tree and case, and reproduces.
  it('agrees node for node on 12,000 random trees and bounds', () => {
    const document = parseBody('').ownerDocument;
    expect(runSliceDifferential(document, 20261203, 600, 20)).toBe(12000);
  }, 60_000);
});

describe('sliceBetween on a long reply chain', () => {
  // Regression: a 56-message Gmail thread froze the reader, 7.5 s of it in
  // this function: every segment deep-cloned the WHOLE body and then deleted
  // all but that segment, so a body cost document × quote levels, and every
  // older message repeated that for its own history. Breaks if a slice copies
  // anything that does not end up in it, the whole body above all.
  it('copies only the nodes each segment holds', () => {
    const body = parseBody(gmailReplyChain(40));
    const costs = sliceCosts(body);
    expect(costs).toHaveLength(40);
    expect(costs.filter((cost) => cost.copiedWholeBody)).toEqual([]);
    expect(costs.map((cost) => cost.cloned)).toEqual(costs.map((cost) => cost.sliceNodes));
    // And so no segment comes near the size of the body, as each one did.
    const bodyNodes = subtreeNodes(body).length;
    expect(Math.max(...costs.map((cost) => cost.cloned))).toBeLessThan(bodyNodes / 4);
  });
});

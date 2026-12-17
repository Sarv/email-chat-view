/**
 * A long reply chain, and what slicing it into segments costs.
 *
 * Shaped the way Gmail builds one: each message is its own text and signature,
 * then an attribution and a blockquote holding the whole conversation before
 * it. So the nesting is as deep as the thread is long, and a body is sliced
 * once per quote level. This is the shape that froze the reader.
 */
import { sliceBetween, type SliceBounds } from '../../src/transform/dom-slice.js';

import { countClones } from './clone-counter.js';
import { subtreeNodes } from './random-tree.js';

/** The newest message of a `levels`-message Gmail thread, as body HTML. */
export function gmailReplyChain(levels: number): string {
  let html = '<div dir="ltr"><p>message 1</p></div>';
  for (let n = 2; n <= levels; n += 1) {
    html =
      `<div dir="ltr"><p>message ${n}</p><table><tbody>` +
      `<tr><td>Person ${n}</td></tr><tr><td>Team</td></tr><tr><td>+1 555 0100</td></tr>` +
      `</tbody></table></div>` +
      `<div class="gmail_quote"><div dir="ltr" class="gmail_attr">` +
      `On Mon, Nov 2 2026 at 10:05 Person ${n - 1} wrote:<br></div>` +
      `<blockquote class="gmail_quote">${html}</blockquote></div>`;
  }
  return html;
}

/** What one segment's slice cost. */
export interface SliceCost {
  /** Nodes created by `cloneNode` for this slice. */
  cloned: number;
  /** Nodes in the slice it returned, not counting the holder it creates. */
  sliceNodes: number;
  /** Whether the slice deep-cloned the whole body. */
  copiedWholeBody: boolean;
}

/** Slice `body` once per segment, the way `splitMailBody` does, and count each slice's clones. */
export function sliceCosts(body: Element): SliceCost[] {
  const attributions = Array.from(body.querySelectorAll('.gmail_attr'));
  const segments: SliceBounds[] = [
    { endBefore: attributions[0] },
    ...attributions.map((attribution, index) => ({
      startAfter: attribution,
      endBefore: attributions[index + 1],
    })),
  ];
  const document = body.ownerDocument;
  const samples = [body, document.createTextNode(''), document.createComment('')];
  return segments.map((bounds) => {
    const { result, cloned, deepSources } = countClones(samples, () => sliceBetween(body, bounds));
    return {
      cloned,
      sliceNodes: subtreeNodes(result).length - 1,
      copiedWholeBody: deepSources.includes(body),
    };
  });
}

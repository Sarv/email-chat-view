/**
 * The REFERENCE `sliceBetween`: the 0.2.7 implementation, frozen, for the
 * differential test only.
 *
 * It slices by subtraction: deep-clone the whole root, then delete everything
 * outside the bounds. That is correct and simple, and it is O(document) per
 * slice, so a reply chain sliced once per quote level cost O(document ×
 * levels) and froze the reader. `src/transform/dom-slice.ts` now copies only
 * what lands in the slice; this copy is what it must agree with, node for node,
 * on every input.
 *
 * Self-contained on purpose: it imports nothing from `src`, so a later change
 * to a shared helper (`pathTo`, `removeFromNodeOnward`) cannot move the oracle
 * along with the code under test. Do not "fix" or refactor it; if the slice's
 * behaviour is meant to change, change the differential test's expectations
 * and say so.
 */

function referencePathTo(node: Node, root: Node): number[] | null {
  const path: number[] = [];
  let current: Node = node;
  while (current !== root) {
    const parent: Node | null = current.parentNode;
    if (!parent) return null;
    path.unshift(Array.prototype.indexOf.call(parent.childNodes, current));
    current = parent;
  }
  return path;
}

function referenceNodeAtPath(root: Node, path: readonly number[]): Node | null {
  let current: Node = root;
  for (const index of path) {
    const child: ChildNode | undefined = current.childNodes[index];
    if (!child) return null;
    current = child;
  }
  return current;
}

function referenceRemoveFromNodeOnward(node: Node, root: Node): void {
  let current: Node | null = node;
  let isCutNode = true;
  while (current && current !== root && current.parentNode) {
    const parent: Node = current.parentNode;
    while (current.nextSibling) parent.removeChild(current.nextSibling);
    if (isCutNode) {
      parent.removeChild(current);
      isCutNode = false;
    }
    current = parent;
  }
}

function referenceRemoveUpToNodeInclusive(node: Node, root: Node): void {
  let current: Node | null = node;
  let isCutNode = true;
  while (current && current !== root && current.parentNode) {
    const parent: Node = current.parentNode;
    while (current.previousSibling) parent.removeChild(current.previousSibling);
    if (isCutNode) {
      parent.removeChild(current);
      isCutNode = false;
    }
    current = parent;
  }
}

/** `sliceBetween` as released in 0.2.7. */
export function referenceSliceBetween(
  root: Element,
  bounds: { startAfter?: Node | null; endBefore?: Node | null } = {},
): Element {
  const holder = root.ownerDocument.createElement('div');

  const startPath = bounds.startAfter ? referencePathTo(bounds.startAfter, root) : null;
  const endPath = bounds.endBefore ? referencePathTo(bounds.endBefore, root) : null;

  const copy = root.cloneNode(true) as Element;

  if (endPath) {
    const endNode = referenceNodeAtPath(copy, endPath);
    if (endNode) referenceRemoveFromNodeOnward(endNode, copy);
  }
  if (startPath) {
    const startNode = referenceNodeAtPath(copy, startPath);
    if (startNode) referenceRemoveUpToNodeInclusive(startNode, copy);
  }

  while (copy.firstChild) holder.appendChild(copy.firstChild);
  return holder;
}

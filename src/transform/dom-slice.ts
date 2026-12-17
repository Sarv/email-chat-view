/**
 * Slicing a document between two nodes, without DOM `Range`.
 *
 * The obvious implementation of "give me the content between these two
 * boundaries" is a `Range`: `selectNodeContents`, `setStartAfter`,
 * `setEndBefore`, `cloneContents`. That is what this package's ancestor did,
 * and it works perfectly — in a browser.
 *
 * It does not work anywhere else. `Range` is the most thinly implemented corner
 * of every server-side DOM: linkedom (which this package's own suite runs on,
 * and which the README recommends for Node) has no `setEnd` at all, and
 * `cloneContents` throws `start.cloneNode is not a function` after a
 * `setEndBefore`. Depending on `Range` would mean the splitter silently only
 * worked in a browser, which is the opposite of what `@sarv-in/email-chat-view/transform`
 * promises.
 *
 * So the slice is built by hand, the way `cloneContents` builds one: walk down
 * from the root along the paths to the two boundaries and, at each level,
 * deep-clone the children wholly inside the bounds, shallow-clone the child that
 * holds a boundary and descend into it, and skip everything outside. Only
 * `childNodes`, `cloneNode` and `appendChild` are involved — the parts of the
 * DOM every implementation gets right — and ancestor nesting survives exactly
 * as `cloneContents` keeps it: an ancestor of a boundary comes back as a copy
 * holding only its in-bounds part.
 *
 * It used to be done by subtraction: deep-clone the whole root, then delete
 * everything outside the wanted region. Same result, but every slice paid for
 * the whole document, and a body is sliced once per quote level. In a reply
 * chain each message quotes the whole conversation inside the one before it, so
 * that was O(document × levels) per body, repeated for every older message of
 * the thread carrying its own history: a 56-message Gmail thread spent seven
 * seconds here with the reader frozen. Now a slice costs what it returns plus
 * the two boundary paths.
 *
 * Boundaries are addressed by CHILD-INDEX PATH, computed against the original
 * tree: at each level of the walk the path names the one child that holds the
 * boundary, and two paths compare in document order without
 * `compareDocumentPosition` (see {@link comparePaths}).
 */

/** `NodeFilter.SHOW_TEXT`. `NodeFilter` is undefined outside a browser. */
export const SHOW_TEXT = 4;

/**
 * The child-index path from `root` down to `node`, or null when unrelated.
 *
 * Index within `childNodes`, not `children`: text nodes are boundaries here
 * (an attribution is frequently a bare text node between two `<br>`s), so a
 * path that counted elements only would point at the wrong node or at nothing.
 */
export function pathTo(node: Node, root: Node): number[] | null {
  const path: number[] = [];
  let current: Node = node;
  while (current !== root) {
    const parent: Node | null = current.parentNode;
    // The only way out other than reaching `root`: the walk ran past the top of
    // the tree, so `node` was detached or belongs to a different document.
    if (!parent) return null;
    // `indexOf` cannot miss — `current` was read from `parent`'s own child list
    // one step ago — so there is no "not found" case to guard.
    path.unshift(Array.prototype.indexOf.call(parent.childNodes, current));
    current = parent;
  }
  return path;
}

/**
 * Document order for two {@link pathTo} paths: negative when `a` comes first.
 *
 * This exists instead of `compareDocumentPosition`, and not for the reason the
 * rest of this module exists. The method IS present in linkedom — it is simply
 * WRONG whenever the receiver is a text node. Verified against linkedom 0.18.13:
 * for two text nodes in successive paragraphs, `a.compareDocumentPosition(b)`
 * and `b.compareDocumentPosition(a)` both return `PRECEDING`, which cannot both
 * be true. A boundary in mail HTML is a text node more often than not, so a sort
 * built on that method shuffles the segments of a thread into an arbitrary order
 * and the bubbles come out scrambled — silently, since nothing throws.
 *
 * Child-index paths have no such ambiguity: they are the tree's own addressing,
 * they compare lexicographically, and they are already computed here for the
 * slice itself.
 */
export function comparePaths(a: readonly number[], b: readonly number[]): number {
  for (let depth = 0; depth < Math.min(a.length, b.length); depth += 1) {
    if (a[depth] !== b[depth]) return a[depth]! - b[depth]!;
  }
  // One path is a prefix of the other: the ancestor opens first.
  return a.length - b.length;
}

/**
 * Whether `ancestor` addresses a STRICT ancestor of `descendant`.
 *
 * The path form of `DOCUMENT_POSITION_CONTAINED_BY`. A boundary nested inside
 * the region a previous boundary already consumed is a duplicate anchor, not a
 * new message.
 */
export function isPathPrefix(ancestor: readonly number[], descendant: readonly number[]): boolean {
  if (ancestor.length >= descendant.length) return false;
  return ancestor.every((index, depth) => index === descendant[depth]);
}

/** The node a {@link pathTo} path addresses, or null when the path does not fit. */
export function nodeAtPath(root: Node, path: readonly number[]): Node | null {
  let current: Node = root;
  for (const index of path) {
    const child: ChildNode | undefined = current.childNodes[index];
    if (!child) return null; // the path is deeper or wider than this tree
    current = child;
  }
  return current;
}

/**
 * Remove `node` and everything AFTER it in document order.
 *
 * Walks up the ancestor chain dropping following siblings at each level, so
 * ancestors that also hold content BEFORE the cut survive with that content
 * intact. Removing the ancestors outright would take the kept text with them.
 */
export function removeFromNodeOnward(node: Node, root: Node): void {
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

/**
 * Remove `node` and everything BEFORE it — the mirror of
 * {@link removeFromNodeOnward}, and the half a `Range` would have given for
 * free via `setStartAfter`.
 */
export function removeUpToNodeInclusive(node: Node, root: Node): void {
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

/** Where a slice begins and ends, as nodes in the ORIGINAL tree. */
export interface SliceBounds {
  /** Content starts immediately after this node. Omit to start at the beginning. */
  startAfter?: Node | null;
  /** Content ends immediately before this node. Omit to run to the end. */
  endBefore?: Node | null;
}

/**
 * A detached `<div>` holding the content of `root` between the given bounds.
 *
 * The `Range.cloneContents()` replacement. Returns an element rather than a
 * fragment because every caller immediately wants `innerHTML` or wants to run
 * element-level strip passes over it, and a fragment supports neither.
 *
 * A boundary that cannot be used is IGNORED rather than treated as an error,
 * matching what the `Range` code did with its try/catch: it means "do not cut
 * on this side", which yields a larger segment. Too much text in a bubble is a
 * visible, recoverable flaw; a boundary failure that silently emptied the
 * message would not be. A boundary cannot be used when it is not inside `root`
 * (or is `root` itself), and a start cannot be used when it does not come
 * before the end — the same node, inside it, or after it — so the slice runs
 * from the beginning to the end boundary instead.
 *
 * A start that CONTAINS the end has nothing after it that is also before the
 * end, so that slice holds only empty copies of the start's ancestors.
 */
export function sliceBetween(root: Element, bounds: SliceBounds = {}): Element {
  // No fallback for a root without an `ownerDocument`, and it was tried: a
  // shallow self-clone looks like one until you find that `cloneNode` reaches
  // for `ownerDocument.createElement` too (linkedom does, verifiably). There is
  // nothing this function can do without a document, so the guard would only
  // have moved the failure one line down while reading as protection.
  const holder = root.ownerDocument.createElement('div');

  const endPath = boundaryPath(bounds.endBefore, root);
  let startPath = boundaryPath(bounds.startAfter, root);
  // The rule the subtraction this replaced followed without stating it: it cut
  // the end first, which took a start at, inside or after the end boundary
  // away with it, and a start it could not find again was ignored.
  if (startPath && endPath && comparePaths(startPath, endPath) >= 0) startPath = null;

  // A work list rather than recursion: the walk goes as deep as the boundaries
  // sit, and a mail body nests as deep as whoever wrote it likes.
  const pending: SliceStep[] = [
    { source: root, copy: holder, depth: 0, start: startPath, end: endPath },
  ];
  for (let step = pending.pop(); step; step = pending.pop()) {
    const { source, copy, depth } = step;
    const children = source.childNodes;
    // The children before the one holding the start, and after the one holding
    // the end, are outside the slice: never visited, never copied.
    const first = step.start ? step.start[depth]! : 0;
    const last = step.end ? step.end[depth]! : children.length - 1;
    for (let index = first; index <= last; index += 1) {
      const child = children[index]!;
      const start = index === first ? step.start : null;
      const end = index === last ? step.end : null;
      if (!start && !end) {
        copy.appendChild(child.cloneNode(true)); // wholly inside the bounds
        continue;
      }
      // The boundary node itself: content starts after it, or ends before it.
      if (start?.length === depth + 1 || end?.length === depth + 1) continue;
      // An ancestor of a boundary: copy the node alone, then its in-bounds part.
      const shell = copy.appendChild(child.cloneNode(false));
      pending.push({ source: child, copy: shell, depth: depth + 1, start, end });
    }
  }
  return holder;
}

/** One node of the {@link sliceBetween} walk that holds a boundary below it. */
interface SliceStep {
  /** The node in the ORIGINAL tree. */
  readonly source: Node;
  /** Its copy in the slice, which the in-bounds children are appended to. */
  readonly copy: Node;
  /** How far below `root` `source` sits: the index into a path for its children. */
  readonly depth: number;
  /** The path to the start boundary when it lies inside `source`, else null. */
  readonly start: readonly number[] | null;
  /** The path to the end boundary when it lies inside `source`, else null. */
  readonly end: readonly number[] | null;
}

/**
 * The path to a boundary that can cut, or null. `root` itself cuts nothing:
 * none of `root` lies before or after it.
 */
function boundaryPath(node: Node | null | undefined, root: Node): number[] | null {
  if (!node) return null;
  const path = pathTo(node, root);
  return path?.length ? path : null;
}

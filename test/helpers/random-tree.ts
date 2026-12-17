/**
 * Seeded random DOM trees and slice bounds, for the `sliceBetween`
 * differential test (`runSliceDifferential`).
 *
 * Trees are built with DOM calls, not parsed, so they take shapes a parser
 * would normalise away but a caller's DOM can still hold: any element inside
 * any other, adjacent text nodes, empty text nodes. Every one of those moves a
 * child index, and child indexes are what the slice walks by.
 *
 * Seeded so a failure reproduces: the failing case's message names its seed,
 * tree and case number.
 */
import { expect } from 'vitest';

import { sliceBetween, type SliceBounds } from '../../src/transform/dom-slice.js';

import { referenceSliceBetween } from './reference-slice.js';

export type Random = () => number;

/** mulberry32: a tiny, well-mixed 32-bit PRNG. Same seed, same sequence. */
export function seededRandom(seed: number): Random {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(random: Random, items: readonly T[]): T {
  return items[Math.floor(random() * items.length)]!;
}

const CONTAINER_TAGS = [
  'div',
  'p',
  'span',
  'b',
  'a',
  'font',
  'blockquote',
  'table',
  'tbody',
  'tr',
  'td',
  'ul',
  'li',
  'pre',
];
const VOID_TAGS = ['br', 'hr', 'img'];
const ATTRIBUTES: readonly (readonly [string, string])[] = [
  ['class', 'gmail_quote'],
  ['class', 'gmail_attr'],
  ['dir', 'ltr'],
  ['id', 'm1'],
  ['style', 'margin:0 0 0 .8ex;border-left:1px #ccc solid'],
  ['href', 'https://example.com/?a=1&b=2'],
  ['data-note', 'a "quote" & <angle>'],
  ['title', ''],
];
const TEXTS = [
  '',
  ' ',
  'On Mon, Nov 2 2026 at 10:05 Person wrote:',
  'a & b < c > d',
  ' ',
  'line\nbreak',
  'Thanks!',
];
const COMMENTS = ['', ' note ', '[if mso]>x<![endif]', '-'];

/** A random tree, and the nodes a bound can be drawn from. */
export interface RandomTree {
  /** The slice's root. */
  root: Element;
  /** Holds `root` between two unrelated siblings, so some bounds lie outside it. */
  container: Element;
  /** Every node under `root`, `root` itself included, in document order. */
  inside: Node[];
  /** Nodes not under `root`: its ancestor, its siblings' trees, detached nodes. */
  outside: Node[];
}

function withAttributes(random: Random, element: Element): Element {
  const count = Math.floor(random() * 3);
  for (let i = 0; i < count; i += 1) {
    const [name, value] = pick(random, ATTRIBUTES);
    element.setAttribute(name, value);
  }
  return element;
}

/**
 * Grow `size` random nodes under `parent`, each appended to a random element
 * already in the tree (often the newest, so some branches run deep) and never
 * more than seven levels down.
 */
function grow(document: Document, random: Random, parent: Element, size: number): void {
  const elements: { element: Element; depth: number }[] = [{ element: parent, depth: 0 }];
  for (let i = 0; i < size; i += 1) {
    const at = random() < 0.3 ? elements[elements.length - 1]! : pick(random, elements);
    const roll = random();
    if (roll < 0.45 && at.depth < 7) {
      const element = withAttributes(random, document.createElement(pick(random, CONTAINER_TAGS)));
      at.element.appendChild(element);
      elements.push({ element, depth: at.depth + 1 });
    } else if (roll < 0.55) {
      at.element.appendChild(
        withAttributes(random, document.createElement(pick(random, VOID_TAGS))),
      );
    } else if (roll < 0.83) {
      at.element.appendChild(document.createTextNode(pick(random, TEXTS)));
    } else {
      at.element.appendChild(document.createComment(pick(random, COMMENTS)));
    }
  }
}

/** Every node under `node`, `node` included, in document order. */
export function subtreeNodes(node: Node): Node[] {
  const nodes: Node[] = [];
  const stack: Node[] = [node];
  while (stack.length) {
    const current = stack.pop()!;
    nodes.push(current);
    for (let i = current.childNodes.length - 1; i >= 0; i -= 1) stack.push(current.childNodes[i]!);
  }
  return nodes;
}

export function randomTree(document: Document, random: Random, maxNodes: number): RandomTree {
  const container = document.createElement('div');
  const before = document.createElement('p');
  const root = withAttributes(random, document.createElement(random() < 0.5 ? 'div' : 'body'));
  const after = document.createElement('div');
  grow(document, random, before, 3);
  // Sometimes nothing at all: an empty root is an input too.
  grow(document, random, root, Math.floor(random() * (maxNodes + 1)));
  grow(document, random, after, 3);
  container.append(before, root, after);

  const detached = document.createElement('blockquote');
  detached.appendChild(document.createTextNode('detached'));
  const outside = [
    container,
    ...subtreeNodes(before),
    ...subtreeNodes(after),
    ...subtreeNodes(detached),
    document.createTextNode('loose'),
    document.createComment('loose'),
  ];
  return { root, container, inside: subtreeNodes(root), outside };
}

/** A node in a relation to `node` where order and containment rules matter. */
function relatedTo(random: Random, node: Node, tree: RandomTree): Node | null {
  const ancestors: Node[] = [];
  for (let up = node.parentNode; up; up = up.parentNode) ancestors.push(up);
  const parent = node.parentNode;
  const options: (Node | null)[] = [
    node, // the same node on both sides
    ancestors.length ? pick(random, ancestors) : null, // possibly root, or beyond it
    pick(random, subtreeNodes(node)), // a descendant, or itself
    node.previousSibling,
    node.nextSibling,
    parent?.firstChild ?? null,
    parent?.lastChild ?? null,
    tree.root.firstChild,
    tree.root.lastChild,
  ];
  return pick(random, options);
}

/** A bound drawn from every kind there is: absent, null, outside, inside. */
function anyBound(random: Random, tree: RandomTree): Node | null | undefined {
  const roll = random();
  if (roll < 0.05) return null;
  if (roll < 0.1) return undefined;
  if (roll < 0.2) return pick(random, tree.outside);
  return pick(random, tree.inside);
}

/** Random bounds, about half of them a related pair. `null` means call with no bounds. */
export function randomBounds(random: Random, tree: RandomTree): SliceBounds | null {
  if (random() < 0.03) return null;
  let first = anyBound(random, tree);
  let second = random() < 0.5 && first ? relatedTo(random, first, tree) : anyBound(random, tree);
  if (random() < 0.5) [first, second] = [second, first];
  const bounds: SliceBounds = {};
  // A key left out and a key set to undefined must behave the same.
  if (first !== undefined || random() < 0.5) bounds.startAfter = first;
  if (second !== undefined || random() < 0.5) bounds.endBefore = second;
  return bounds;
}

/**
 * A serialisation that keeps every node boundary: two adjacent text nodes stay
 * two, an empty text node stays visible, attributes keep their order. Stricter
 * than `innerHTML`, which merges the first and drops the second.
 */
export function dumpTree(node: Node): string {
  const parts: string[] = [];
  const stack: (Node | string)[] = [node];
  while (stack.length) {
    const current = stack.pop()!;
    if (typeof current === 'string') {
      parts.push(current);
    } else if (current.nodeType === 1) {
      const element = current as Element;
      const name = element.tagName.toLowerCase();
      const attributes = Array.from(
        element.attributes,
        (a) => ` ${a.name}=${JSON.stringify(a.value)}`,
      );
      parts.push(`<${name}${attributes.join('')}>`);
      stack.push(`</${name}>`);
      for (let i = element.childNodes.length - 1; i >= 0; i -= 1)
        stack.push(element.childNodes[i]!);
    } else {
      parts.push(`#${current.nodeType}${JSON.stringify(current.nodeValue)}`);
    }
  }
  return parts.join('');
}

/** Where a bound sits, for a failure message. */
function describeBound(node: Node | null | undefined, tree: RandomTree): string {
  if (node === undefined || node === null) return String(node);
  const at = tree.inside.indexOf(node);
  if (at >= 0) return `inside #${at} (${node.nodeName})`;
  return `outside #${tree.outside.indexOf(node)} (${node.nodeName})`;
}

/**
 * Slice `trees × boundsPerTree` random cases with both the reference (0.2.7)
 * and the current `sliceBetween`, and fail on the first case where they differ
 * in any node, or where either one changed the source tree. Returns the
 * number of cases compared.
 */
export function runSliceDifferential(
  document: Document,
  seed: number,
  trees: number,
  boundsPerTree: number,
): number {
  const random = seededRandom(seed);
  let compared = 0;
  for (let t = 0; t < trees; t += 1) {
    const tree = randomTree(document, random, 60);
    const source = dumpTree(tree.container);
    for (let b = 0; b < boundsPerTree; b += 1) {
      const bounds = randomBounds(random, tree);
      const expected = bounds
        ? referenceSliceBetween(tree.root, bounds)
        : referenceSliceBetween(tree.root);
      const actual = bounds ? sliceBetween(tree.root, bounds) : sliceBetween(tree.root);
      const actualDump = dumpTree(actual);
      const expectedDump = dumpTree(expected);
      const sourceNow = dumpTree(tree.container);
      // Only a failing case pays for the message.
      if (
        actualDump !== expectedDump ||
        actual.innerHTML !== expected.innerHTML ||
        sourceNow !== source
      ) {
        const context =
          `seed ${seed}, tree ${t}, case ${b}: ` +
          `startAfter ${describeBound(bounds?.startAfter, tree)}, ` +
          `endBefore ${describeBound(bounds?.endBefore, tree)}, ` +
          `root ${tree.root.outerHTML}`;
        expect(actualDump, context).toBe(expectedDump);
        expect(actual.innerHTML, context).toBe(expected.innerHTML);
        expect(sourceNow, `${context} (source tree changed)`).toBe(source);
      }
      compared += 1;
    }
  }
  return compared;
}

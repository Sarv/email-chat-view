/**
 * How many nodes a piece of code made with `cloneNode`.
 *
 * Patches `cloneNode` where each sample's DOM defines it (linkedom defines it
 * separately on elements, text and comments; a browser DOM once, on `Node`),
 * and counts every node of every clone a caller asked for: a deep clone counts
 * its whole subtree. Calls a DOM makes from inside its own `cloneNode` (a
 * linkedom deep clone copies text nodes through their own method) belong to
 * the outer clone and are not counted twice.
 */
import { subtreeNodes } from './random-tree.js';

type CloneNode = (this: Node, deep?: boolean) => Node;

export interface CloneCount<T> {
  result: T;
  /** Nodes created by cloning, summed over every clone. */
  cloned: number;
  /** The nodes that were deep-cloned, in call order. */
  deepSources: Node[];
}

/** The object on `node`'s prototype chain that defines `cloneNode`. */
function cloneNodeOwner(node: Node): { cloneNode: CloneNode } {
  let owner: object | null = node;
  while (owner && !Object.prototype.hasOwnProperty.call(owner, 'cloneNode')) {
    owner = Object.getPrototypeOf(owner) as object | null;
  }
  if (!owner) throw new Error(`no cloneNode on ${node.nodeName}`);
  return owner as { cloneNode: CloneNode };
}

/** Run `run`, counting what it clones. `samples`: one node of each kind it may clone. */
export function countClones<T>(samples: readonly Node[], run: () => T): CloneCount<T> {
  const owners = [...new Set(samples.map(cloneNodeOwner))];
  const originals = owners.map((owner) => owner.cloneNode);
  let nesting = 0;
  let cloned = 0;
  const deepSources: Node[] = [];

  owners.forEach((owner, index) => {
    const original = originals[index]!;
    owner.cloneNode = function countedCloneNode(this: Node, deep?: boolean): Node {
      nesting += 1;
      try {
        const copy = original.call(this, deep);
        if (nesting === 1) {
          cloned += subtreeNodes(copy).length;
          if (deep) deepSources.push(this);
        }
        return copy;
      } finally {
        nesting -= 1;
      }
    };
  });
  try {
    const result = run();
    return { result, cloned, deepSources };
  } finally {
    owners.forEach((owner, index) => {
      owner.cloneNode = originals[index]!;
    });
  }
}

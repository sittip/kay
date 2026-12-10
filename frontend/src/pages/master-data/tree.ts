// Pure helpers for the hierarchical master data (category tree, department tree).

export interface TreeNode<T> {
  id: string;
  parentId: string | null;
  children: T[];
}

export interface FlatRow<T> {
  node: T;
  depth: number;
  hasChildren: boolean;
  expanded: boolean;
}

/**
 * Flattens a tree into visible rows. Without a search, children of collapsed nodes are hidden.
 * With a search, a node is shown when it or any descendant matches, and its ancestors are kept
 * (and treated as expanded) so the match is shown in context.
 */
export function flattenTree<T extends TreeNode<T>>(
  roots: T[],
  options: { expanded: ReadonlySet<string>; search?: string; text: (node: T) => string },
): FlatRow<T>[] {
  const q = (options.search ?? '').trim().toLocaleLowerCase();
  const rows: FlatRow<T>[] = [];

  const matches = (node: T): boolean =>
    options.text(node).toLocaleLowerCase().includes(q) || node.children.some((c) => matches(c));

  const visit = (nodes: T[], depth: number) => {
    for (const node of nodes) {
      if (q && !matches(node)) continue;
      const expanded = q ? true : options.expanded.has(node.id);
      rows.push({ node, depth, hasChildren: node.children.length > 0, expanded });
      if (expanded) visit(node.children, depth + 1);
    }
  };
  visit(roots, 0);
  return rows;
}

/** Builds a tree from a flat list with parentId; orphans (parent filtered out) become roots. */
export function buildTree<T extends { id: string; parentId: string | null }>(
  items: T[],
  compare: (a: T, b: T) => number,
): (T & { children: (T & { children: unknown[] })[] })[] {
  type Node = T & { children: Node[] };
  const byId = new Map<string, Node>(items.map((i) => [i.id, { ...i, children: [] }]));
  const roots: Node[] = [];
  for (const node of byId.values()) {
    const parent = node.parentId ? byId.get(node.parentId) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  const sort = (nodes: Node[]) => {
    nodes.sort(compare);
    nodes.forEach((n) => sort(n.children));
  };
  sort(roots);
  return roots;
}

/** The id itself plus all of its descendants in a flat parentId list (invalid parents for a move). */
export function selfAndDescendants(items: { id: string; parentId: string | null }[], id: string): Set<string> {
  const children = new Map<string, string[]>();
  for (const i of items) {
    if (!i.parentId) continue;
    const list = children.get(i.parentId) ?? [];
    list.push(i.id);
    children.set(i.parentId, list);
  }
  const result = new Set<string>();
  const stack = [id];
  while (stack.length) {
    const current = stack.pop()!;
    if (result.has(current)) continue;
    result.add(current);
    stack.push(...(children.get(current) ?? []));
  }
  return result;
}

/** "A › B › C" labels for parent pickers, ordered depth-first. */
export function pathOptions<T extends { id: string; parentId: string | null }>(
  items: T[],
  label: (item: T) => string,
): { id: string; label: string; item: T }[] {
  const byId = new Map(items.map((i) => [i.id, i]));
  const pathOf = (item: T): string[] => {
    const parts: string[] = [];
    const seen = new Set<string>();
    let current: T | undefined = item;
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      parts.unshift(label(current));
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }
    return parts;
  };
  return items
    .map((item) => ({ id: item.id, label: pathOf(item).join(' › '), item }))
    .sort((a, b) => a.label.localeCompare(b.label, 'th'));
}

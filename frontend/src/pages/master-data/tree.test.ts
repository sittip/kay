import { describe, expect, it } from 'vitest';
import { buildTree, flattenTree, pathOptions, selfAndDescendants } from './tree';

interface Item {
  id: string;
  parentId: string | null;
  name: string;
}
const items: Item[] = [
  { id: 'it', parentId: null, name: 'IT' },
  { id: 'nb', parentId: 'it', name: 'Notebook' },
  { id: 'gm', parentId: 'nb', name: 'Gaming' },
  { id: 'mon', parentId: 'it', name: 'Monitor' },
  { id: 'off', parentId: null, name: 'Office' },
];
const tree = buildTree(items, (a, b) => a.name.localeCompare(b.name)) as unknown as (Item & { children: never[] })[];
const text = (n: Item) => n.name;

describe('category / department tree helpers', () => {
  it('builds a sorted tree', () => {
    expect(tree.map((n) => n.id)).toEqual(['it', 'off']);
    expect((tree[0].children as Item[]).map((n) => n.id)).toEqual(['mon', 'nb']);
  });

  it('hides children of collapsed nodes', () => {
    const rows = flattenTree(tree as never[], { expanded: new Set(['it']), text });
    expect(rows.map((r) => [(r.node as Item).id, r.depth])).toEqual([
      ['it', 0],
      ['mon', 1],
      ['nb', 1],
      ['off', 0],
    ]);
    expect(rows.find((r) => (r.node as Item).id === 'nb')).toMatchObject({ hasChildren: true, expanded: false });
  });

  it('keeps ancestors of search matches and expands them', () => {
    const rows = flattenTree(tree as never[], { expanded: new Set(), search: 'gam', text });
    expect(rows.map((r) => (r.node as Item).id)).toEqual(['it', 'nb', 'gm']);
  });

  it('lists a node and its descendants (invalid new parents)', () => {
    expect([...selfAndDescendants(items, 'it')].sort()).toEqual(['gm', 'it', 'mon', 'nb']);
    expect([...selfAndDescendants(items, 'gm')]).toEqual(['gm']);
  });

  it('labels options with their full path', () => {
    expect(pathOptions(items, (i) => i.name).map((o) => o.label)).toEqual(['IT', 'IT › Monitor', 'IT › Notebook', 'IT › Notebook › Gaming', 'Office']);
  });

  it('survives a cycle in bad data', () => {
    const cyclic = [
      { id: 'a', parentId: 'b', name: 'A' },
      { id: 'b', parentId: 'a', name: 'B' },
    ];
    expect(pathOptions(cyclic, (i) => i.name)).toHaveLength(2);
  });
});

import dagre from '@dagrejs/dagre';
import type { FlowDiff, Layout } from './model';

export const NODE_WIDTH = 236;
export const NODE_HEIGHT = 56;
const LABEL_MAX_CHARS = 26;

/**
 * Lays out the union of both versions as one top-to-bottom graph, so removed
 * elements stay visible where they used to be.
 */
export function layoutDiff(diff: FlowDiff): Layout {
  const g = new dagre.graphlib.Graph({ multigraph: true });
  g.setGraph({ rankdir: 'TB', nodesep: 40, ranksep: 56, edgesep: 28, marginx: 48, marginy: 48 });
  g.setDefaultEdgeLabel(() => ({}));

  const nodes = diff.elements.filter((e) => e.isNode);
  for (const node of nodes) g.setNode(node.key, { width: NODE_WIDTH, height: NODE_HEIGHT });

  for (const edge of diff.edges) {
    if (!g.hasNode(edge.source) || !g.hasNode(edge.target)) continue;
    const chars = Math.min(edge.label.length, LABEL_MAX_CHARS);
    g.setEdge(
      edge.source,
      edge.target,
      {
        width: edge.label ? chars * 6.8 + 18 : 0,
        height: edge.label ? 20 : 0,
        labelpos: 'c',
        // Keep the main path straight; let fault paths and removed paths bend around it.
        weight: edge.kind === 'fault' || edge.status === 'removed' ? 1 : 3,
      },
      edge.id,
    );
  }

  dagre.layout(g);

  const graph = g.graph();
  return {
    width: Math.ceil(graph.width ?? 0),
    height: Math.ceil(graph.height ?? 0),
    nodes: nodes.map((n) => {
      const p = g.node(n.key);
      return { key: n.key, x: Math.round(p.x - p.width / 2), y: Math.round(p.y - p.height / 2), width: p.width, height: p.height };
    }),
    edges: g.edges().map((e) => {
      const p = g.edge(e);
      return {
        id: e.name!,
        points: p.points.map((pt) => ({ x: Math.round(pt.x), y: Math.round(pt.y) })),
        labelX: p.x === undefined ? undefined : Math.round(p.x),
        labelY: p.y === undefined ? undefined : Math.round(p.y),
      };
    }),
  };
}

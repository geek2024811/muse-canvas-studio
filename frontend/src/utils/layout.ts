import dagre from '@dagrejs/dagre';
import type { Edge, Node } from '@xyflow/react';
import type { WorkflowNodeData } from '../types/workflow';

export function autoLayoutGraph(
  nodes: Node<WorkflowNodeData>[],
  edges: Edge[],
): Node<WorkflowNodeData>[] {
  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({
    rankdir: 'LR',
    nodesep: 68,
    ranksep: 105,
    marginx: 40,
    marginy: 40,
  });

  const layoutable = nodes.filter((n) => n.data.kind !== 'group');
  const groups = nodes.filter((n) => n.data.kind === 'group');

  for (const node of layoutable) {
    const width = 296;
    const height =
      node.data.kind === 'video' || node.data.kind === 'image' || node.data.kind === 'pick'
        ? 236
        : 168;
    g.setNode(node.id, { width, height });
  }

  for (const edge of edges) {
    if (g.hasNode(edge.source) && g.hasNode(edge.target)) {
      g.setEdge(edge.source, edge.target);
    }
  }

  dagre.layout(g);

  const nextLayoutable = layoutable.map((node) => {
    const pos = g.node(node.id);
    return {
      ...node,
      position: {
        x: Math.round(pos.x - pos.width / 2),
        y: Math.round(pos.y - pos.height / 2),
      },
    };
  });

  return [...groups, ...nextLayoutable];
}

import type { Edge, Node } from '@xyflow/react';
import type { WorkflowNodeData } from '../types/workflow';

const CARD_WIDTH = 288;
const COL_GAP = 136; // Generous horizontal corridor for crisp straight/orthogonal wires
const ROW_GAP = 48;  // Guaranteed vertical gap so cards never collide

function estimateNodeHeight(node: Node<WorkflowNodeData>): number {
  const measured = (node as any).measured?.height || node.height || 0;
  const d = node.data;

  let est = 190;
  if (d.kind === 'video') {
    est = d.outputVideoUrl && d.status === 'completed' ? 350 : 235;
  } else if (d.kind === 'export') {
    est = d.exportVideoUrl && d.status === 'completed' ? 360 : 180;
  } else if (d.kind === 'split') {
    est = d.shots && d.shots.length > 0 ? 255 : 165;
  } else if (d.kind === 'asset') {
    est = d.previewUrl ? 285 : 220;
  } else if (d.kind === 'image' || d.kind === 'pick') {
    est = d.previewUrl || (d.candidates && d.candidates.length > 0) ? 295 : 240;
  } else if (d.kind === 'write') {
    est = 215;
  } else if (d.kind === 'text') {
    est = 190;
  } else if (d.kind === 'space') {
    est = 205;
  }

  // Always take the larger of actual DOM measured height and safe content estimate
  return Math.max(measured, est);
}

/**
 * Clean left-to-right column-aligned DAG layout:
 * - Zero overlaps (uses real DOM measured height + content-aware floor)
 * - Pure inputs stay neatly aligned in column 0
 * - Every column is vertically centered on the same horizontal axis so primary pipelines form straight lines
 * - Orders siblings by parent center-Y & segmentIndex to prevent wire crossings
 */
export function autoLayoutGraph(
  nodes: Node<WorkflowNodeData>[],
  edges: Edge[],
): Node<WorkflowNodeData>[] {
  const groups = nodes.filter((n) => n.data.kind === 'group');
  const layoutable = nodes.filter((n) => n.data.kind !== 'group');
  if (layoutable.length === 0) return nodes;

  const nodeMap = new Map(layoutable.map((n) => [n.id, n]));
  const parents = new Map<string, string[]>();
  const children = new Map<string, string[]>();
  const inDeg = new Map<string, number>();

  for (const n of layoutable) {
    parents.set(n.id, []);
    children.set(n.id, []);
    inDeg.set(n.id, 0);
  }

  for (const e of edges) {
    if (nodeMap.has(e.source) && nodeMap.has(e.target) && e.source !== e.target) {
      children.get(e.source)!.push(e.target);
      parents.get(e.target)!.push(e.source);
      inDeg.set(e.target, (inDeg.get(e.target) || 0) + 1);
    }
  }

  // Longest-path topological column assignment (roots stay at col 0)
  const colOf = new Map<string, number>();
  const queue: string[] = [];
  for (const n of layoutable) {
    if ((inDeg.get(n.id) || 0) === 0) {
      colOf.set(n.id, 0);
      queue.push(n.id);
    }
  }

  const remainingIn = new Map(inDeg);
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++];
    const curCol = colOf.get(cur) || 0;
    for (const ch of children.get(cur) || []) {
      const nextCol = Math.max(colOf.get(ch) || 0, curCol + 1);
      colOf.set(ch, nextCol);
      const deg = (remainingIn.get(ch) || 1) - 1;
      remainingIn.set(ch, deg);
      if (deg === 0) queue.push(ch);
    }
  }

  // Fallback for any disconnected or cyclic nodes
  for (const n of layoutable) {
    if (!colOf.has(n.id)) colOf.set(n.id, 0);
  }

  // Group nodes by column
  const columns = new Map<number, Node<WorkflowNodeData>[]>();
  let maxCol = 0;
  for (const n of layoutable) {
    const c = colOf.get(n.id) || 0;
    if (c > maxCol) maxCol = c;
    if (!columns.has(c)) columns.set(c, []);
    columns.get(c)!.push(n);
  }

  const heightMap = new Map<string, number>();
  for (const n of layoutable) {
    heightMap.set(n.id, estimateNodeHeight(n));
  }

  // Compute total height of each column to find global center axis
  const colTotalHeights = new Map<number, number>();
  let maxColHeight = 0;
  for (let c = 0; c <= maxCol; c++) {
    const colNodes = columns.get(c) || [];
    const totalH =
      colNodes.reduce((sum, n) => sum + (heightMap.get(n.id) || 200), 0) +
      Math.max(0, colNodes.length - 1) * ROW_GAP;
    colTotalHeights.set(c, totalH);
    if (totalH > maxColHeight) maxColHeight = totalH;
  }

  const MARGIN_X = 48;
  const MARGIN_Y = 48;
  const centerY = MARGIN_Y + maxColHeight / 2;

  // Position columns left-to-right; sort each column by parent average center-Y & segmentIndex to minimize crossings
  const centerYMap = new Map<string, number>();
  const posMap = new Map<string, { x: number; y: number }>();

  for (let c = 0; c <= maxCol; c++) {
    const colNodes = columns.get(c) || [];
    colNodes.sort((a, b) => {
      // Explicit segmentIndex ordering keeps Shot 1 -> Shot 2 -> Shot 3 strictly top-to-bottom
      const segA = Number(a.data.segmentIndex || 0);
      const segB = Number(b.data.segmentIndex || 0);
      if (segA && segB && segA !== segB) return segA - segB;

      // In column 0, place video/text inputs above character image inputs cleanly
      if (c === 0) {
        const rankKind = (n: Node<WorkflowNodeData>) => {
          if (n.data.kind === 'text') return 0;
          if (n.data.kind === 'asset' && n.data.outputVideoUrl) return 1;
          if (n.data.kind === 'asset') return 2;
          return 3;
        };
        const rkDiff = rankKind(a) - rankKind(b);
        if (rkDiff !== 0) return rkDiff;
      }

      // Otherwise sort by average center-Y of already-positioned parents
      const avgParentY = (id: string) => {
        const ps = (parents.get(id) || []).filter((pid) => centerYMap.has(pid));
        if (ps.length === 0) return null;
        return ps.reduce((s, pid) => s + (centerYMap.get(pid) || 0), 0) / ps.length;
      };
      const pa = avgParentY(a.id);
      const pb = avgParentY(b.id);
      if (pa !== null && pb !== null && Math.abs(pa - pb) > 1) return pa - pb;

      return (a.position?.y ?? 0) - (b.position?.y ?? 0);
    });

    const colH = colTotalHeights.get(c) || 0;
    let curY = Math.round(centerY - colH / 2);
    const colX = MARGIN_X + c * (CARD_WIDTH + COL_GAP);

    for (const n of colNodes) {
      const nh = heightMap.get(n.id) || 200;
      posMap.set(n.id, { x: colX, y: curY });
      centerYMap.set(n.id, curY + nh / 2);
      curY += nh + ROW_GAP;
    }
  }

  const nextLayoutable = layoutable.map((n) => ({
    ...n,
    position: posMap.get(n.id) || n.position,
  }));

  return [...groups, ...nextLayoutable];
}

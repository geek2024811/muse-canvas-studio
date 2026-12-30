import type { Edge, Node } from '@xyflow/react';
import type { WorkflowNodeData } from '../types/workflow';

const CARD_WIDTH = 288;
const COL_GAP = 140; // Generous horizontal corridor for crisp smooth wires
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
  } else if (d.kind === 'image' || d.kind === 'pick' || d.kind === 'slice') {
    est = d.previewUrl || (d.candidates && d.candidates.length > 0) || (d.slices && d.slices.length > 0) ? 295 : 240;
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
 * Clean left-to-right column-aligned DAG layout (Sugiyama-style ALAP pull-right):
 * - Zero overlaps (uses real DOM measured height + content-aware floor)
 * - Pulls source/side-input nodes rightward to min(targetCol) - 1 so edges never jump across
 *   intermediate columns or cut behind cards (e.g., character ref sits in Col 2 under Split, directly beside Video shots)
 * - Keeps main pipeline nodes (with incoming parents) above pulled-in side inputs to prevent edge crossings
 * - Aligns upstream chains horizontally with their direct targets for clean straight primary wires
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
    const srcNode = nodeMap.get(e.source);
    const tgtNode = nodeMap.get(e.target);
    // Ignore invalid ghost edges targeting pure source nodes (asset/text have no input handle)
    if (
      srcNode &&
      tgtNode &&
      e.source !== e.target &&
      tgtNode.data.kind !== 'asset' &&
      tgtNode.data.kind !== 'text'
    ) {
      children.get(e.source)!.push(e.target);
      parents.get(e.target)!.push(e.source);
      inDeg.set(e.target, (inDeg.get(e.target) || 0) + 1);
    }
  }

  // 1. Forward longest-path topological column assignment
  const colOf = new Map<string, number>();
  const queue: string[] = [];
  for (const n of layoutable) {
    if ((inDeg.get(n.id) || 0) === 0) {
      colOf.set(n.id, 0);
      queue.push(n.id);
    }
  }

  const remainingIn = new Map(inDeg);
  const topoOrder: string[] = [];
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++];
    topoOrder.push(cur);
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
    if (!colOf.has(n.id)) {
      colOf.set(n.id, 0);
      topoOrder.push(n.id);
    }
  }

  // 2. Reverse ALAP tightening: pull nodes with children right up next to their earliest target column
  //    so side inputs (like character reference image) sit directly beside their target nodes with zero skip-column crossings.
  for (let i = topoOrder.length - 1; i >= 0; i--) {
    const id = topoOrder[i];
    const chs = children.get(id) || [];
    if (chs.length === 0) continue;
    const minChildCol = Math.min(...chs.map((c) => colOf.get(c) ?? 0));
    const tightenedCol = minChildCol - 1;
    if (tightenedCol > (colOf.get(id) ?? 0)) {
      colOf.set(id, tightenedCol);
    }
  }

  // Normalize so leftmost occupied column is always 0
  let minCol = Infinity;
  for (const c of colOf.values()) {
    if (c < minCol) minCol = c;
  }
  if (minCol > 0 && Number.isFinite(minCol)) {
    for (const [id, c] of colOf.entries()) {
      colOf.set(id, c - minCol);
    }
  }

  // 3. Group nodes by column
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

  const rankKind = (n: Node<WorkflowNodeData>) => {
    if (n.data.kind === 'text') return 0;
    if (n.data.kind === 'asset' && n.data.outputVideoUrl) return 1;
    if (n.data.kind === 'split') return 1;
    if (n.data.kind === 'asset') return 2;
    return 3;
  };

  // 4. Initial left-to-right column positioning
  const centerYMap = new Map<string, number>();
  const posMap = new Map<string, { x: number; y: number }>();

  for (let c = 0; c <= maxCol; c++) {
    const colNodes = columns.get(c) || [];
    colNodes.sort((a, b) => {
      // Explicit segmentIndex ordering keeps Shot 1 -> Shot 2 -> Shot 3 strictly top-to-bottom
      const segA = Number(a.data.segmentIndex || 0);
      const segB = Number(b.data.segmentIndex || 0);
      if (segA && segB && segA !== segB) return segA - segB;

      // Continuing main-chain nodes (with upstream parents) stay above newly pulled-in root inputs
      // so upstream horizontal wires stay on top without crossing side-input fan-outs
      const hasParentA = (parents.get(a.id) || []).length > 0 ? 0 : 1;
      const hasParentB = (parents.get(b.id) || []).length > 0 ? 0 : 1;
      if (hasParentA !== hasParentB) return hasParentA - hasParentB;

      // Sort sibling branches by average center-Y of already-positioned parents
      const avgParentY = (id: string) => {
        const ps = (parents.get(id) || []).filter((pid) => centerYMap.has(pid));
        if (ps.length === 0) return null;
        return ps.reduce((s, pid) => s + (centerYMap.get(pid) || 0), 0) / ps.length;
      };
      const pa = avgParentY(a.id);
      const pb = avgParentY(b.id);
      if (pa !== null && pb !== null && Math.abs(pa - pb) > 1) return pa - pb;

      const rkDiff = rankKind(a) - rankKind(b);
      if (rkDiff !== 0) return rkDiff;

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

  // 5. Reverse vertical alignment pass: align upstream nodes directly to their target children's center-Y
  //    (e.g., source video in Col 0 aligns straight horizontally with Split in Col 1 top)
  for (let c = maxCol - 1; c >= 0; c--) {
    const colNodes = columns.get(c) || [];
    if (colNodes.length === 0) continue;

    const deltas: number[] = [];
    for (const n of colNodes) {
      const chs = (children.get(n.id) || []).filter((cid) => centerYMap.has(cid));
      if (chs.length === 0) continue;
      const targetCenter =
        chs.reduce((sum, cid) => sum + (centerYMap.get(cid) || 0), 0) / chs.length;
      const curCenter = centerYMap.get(n.id) || 0;
      deltas.push(targetCenter - curCenter);
    }

    if (deltas.length === 0) continue;
    const shiftY = Math.round(deltas.reduce((s, d) => s + d, 0) / deltas.length);
    if (Math.abs(shiftY) < 2) continue;

    for (const n of colNodes) {
      const p = posMap.get(n.id)!;
      const nh = heightMap.get(n.id) || 200;
      const ny = p.y + shiftY;
      posMap.set(n.id, { x: p.x, y: ny });
      centerYMap.set(n.id, ny + nh / 2);
    }
  }

  // 6. Normalize minimum Y to MARGIN_Y so no card ever drifts negative
  let minY = Infinity;
  for (const p of posMap.values()) {
    if (p.y < minY) minY = p.y;
  }
  const offsetY = Number.isFinite(minY) ? MARGIN_Y - minY : 0;

  const nextLayoutable = layoutable.map((n) => {
    const p = posMap.get(n.id);
    if (!p) return n;
    return {
      ...n,
      position: { x: p.x, y: Math.round(p.y + offsetY) },
    };
  });

  return [...groups, ...nextLayoutable];
}

import { describe, diffProperties, diffSettings } from './describe';
import type { Change, Connector, EdgeDiff, ElementDiff, FlowDiff, FlowElement, FlowModel, Status } from './model';

const connectionPath = (c: Connector) => (c.label ? `Connects to (${c.label})` : 'Connects to');
const targetName = (model: FlowModel, target: string) => model.elements.get(target)?.label ?? target;

/** Where each connection of an element leads, old against new. */
function diffConnections(a: FlowElement, b: FlowElement, before: FlowModel, after: FlowModel): Change[] {
  const out: Change[] = [];
  const old = new Map(a.connectors.map((c) => [c.slot, c]));
  const cur = new Map(b.connectors.map((c) => [c.slot, c]));
  for (const slot of new Set([...cur.keys(), ...old.keys()])) {
    const ca = old.get(slot);
    const cb = cur.get(slot);
    if (ca && cb && ca.target === cb.target) continue;
    out.push({
      path: connectionPath((cb ?? ca)!),
      before: ca && targetName(before, ca.target),
      after: cb && targetName(after, cb.target),
    });
  }
  return out;
}

function edgesOf(model: FlowModel): Map<string, Omit<EdgeDiff, 'status'>> {
  const edges = new Map<string, Omit<EdgeDiff, 'status'>>();
  for (const el of model.elements.values()) {
    for (const c of el.connectors) {
      // A connector that points at an element that does not exist cannot be drawn.
      if (!model.elements.has(c.target)) continue;
      const id = `${el.key}→${c.target}#${c.slot}`;
      edges.set(id, { id, source: el.key, target: c.target, label: c.label, kind: c.kind });
    }
  }
  return edges;
}

/**
 * Compares two flows by meaning rather than by text. Elements are matched by
 * API name, so reordered XML, reformatting and moved canvas positions produce
 * no differences.
 */
export function diffFlows(before: FlowModel, after: FlowModel): FlowDiff {
  const elements: ElementDiff[] = [];
  const counts = { added: 0, removed: 0, modified: 0 };
  const keys = [...after.elements.keys(), ...[...before.elements.keys()].filter((k) => !after.elements.has(k))];

  for (const key of keys) {
    const a = before.elements.get(key);
    const b = after.elements.get(key);
    const current = (b ?? a)!;
    let status: Status;
    let changes: Change[] = [];
    let connectionOnly = false;

    if (!a) status = 'added';
    else if (!b) status = 'removed';
    else {
      const properties = diffProperties(a.raw, b.raw);
      if (a.type !== b.type) properties.unshift({ path: 'Element type', before: a.typeLabel, after: b.typeLabel });
      const connections = diffConnections(a, b, before, after);
      changes = [...properties, ...connections];
      status = changes.length > 0 ? 'modified' : 'unchanged';
      connectionOnly = properties.length === 0 && connections.length > 0;
    }
    if (status !== 'unchanged') counts[status]++;

    const owner = b ? after : before;
    elements.push({
      key,
      name: current.name,
      type: current.type,
      typeLabel: current.typeLabel,
      label: current.label,
      subtitle: current.subtitle,
      isNode: current.isNode,
      status,
      connectionOnly,
      changes,
      properties: [
        ...describe(current.raw),
        ...current.connectors.map((c) => ({ path: connectionPath(c), after: targetName(owner, c.target) })),
      ],
    });
  }

  const oldEdges = edgesOf(before);
  const newEdges = edgesOf(after);
  const edges: EdgeDiff[] = [];
  for (const [id, edge] of newEdges) edges.push({ ...edge, status: oldEdges.has(id) ? 'unchanged' : 'added' });
  for (const [id, edge] of oldEdges) if (!newEdges.has(id)) edges.push({ ...edge, status: 'removed' });

  return {
    flowLabel: after.label || before.label,
    elements,
    edges,
    settings: diffSettings(before.settings, after.settings),
    counts,
  };
}

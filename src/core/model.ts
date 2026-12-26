/** Parsed XML: every leaf is a string, repeated tags become arrays. */
export type Json = string | Json[] | JsonObject;
export interface JsonObject {
  [key: string]: Json;
}

export type Status = 'added' | 'removed' | 'modified' | 'unchanged';

/** One outgoing connection of an element. `slot` identifies which one (default path, fault, an outcome…). */
export interface Connector {
  slot: string;
  label: string;
  target: string;
  kind: 'normal' | 'fault';
}

export interface FlowElement {
  /** Unique within a flow. The API name, or `$start` for the start element. */
  key: string;
  name: string;
  /** Metadata tag, e.g. `decisions`. */
  type: string;
  typeLabel: string;
  label: string;
  subtitle: string;
  /** Canvas element (true) or resource such as a variable or formula (false). */
  isNode: boolean;
  raw: JsonObject;
  connectors: Connector[];
}

export interface FlowModel {
  label: string;
  /** Flow-level properties that are not elements: status, apiVersion, processType… */
  settings: JsonObject;
  elements: Map<string, FlowElement>;
}

/** One property-level difference. `before` undefined means added; `after` undefined means removed. */
export interface Change {
  path: string;
  before?: string;
  after?: string;
}

export interface ElementDiff {
  key: string;
  name: string;
  type: string;
  typeLabel: string;
  label: string;
  subtitle: string;
  isNode: boolean;
  status: Status;
  /** True when the only differences are where the element connects to. */
  connectionOnly: boolean;
  /** What differs. Empty for added, removed and unchanged elements. */
  changes: Change[];
  /** Full property list of the element (new version, or old version if removed). */
  properties: Change[];
}

export interface EdgeDiff {
  id: string;
  source: string;
  target: string;
  label: string;
  kind: 'normal' | 'fault';
  status: Exclude<Status, 'modified'>;
}

export interface FlowDiff {
  flowLabel: string;
  elements: ElementDiff[];
  edges: EdgeDiff[];
  settings: Change[];
  counts: { added: number; removed: number; modified: number };
}

export interface LayoutNode {
  key: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LayoutEdge {
  id: string;
  points: { x: number; y: number }[];
  labelX?: number;
  labelY?: number;
}

export interface Layout {
  width: number;
  height: number;
  nodes: LayoutNode[];
  edges: LayoutEdge[];
}

/** Everything the webview needs to draw one comparison. */
export interface ViewModel {
  fileName: string;
  beforeLabel: string;
  afterLabel: string;
  diff?: FlowDiff;
  layout?: Layout;
  error?: string;
}

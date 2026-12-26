import { XMLParser } from 'fast-xml-parser';
import type { Connector, FlowElement, FlowModel, Json, JsonObject } from './model';

/** Elements that sit on the Flow Builder canvas. */
const NODE_TYPES: Record<string, string> = {
  actionCalls: 'Action',
  apexPluginCalls: 'Apex Plugin',
  assignments: 'Assignment',
  collectionProcessors: 'Collection Processor',
  customErrors: 'Custom Error',
  decisions: 'Decision',
  loops: 'Loop',
  orchestratedStages: 'Stage',
  recordCreates: 'Create Records',
  recordDeletes: 'Delete Records',
  recordLookups: 'Get Records',
  recordRollbacks: 'Roll Back Records',
  recordUpdates: 'Update Records',
  screens: 'Screen',
  steps: 'Step',
  subflows: 'Subflow',
  transforms: 'Transform',
  waits: 'Wait',
};

/** Resources: they have a name but no place on the canvas. */
const RESOURCE_TYPES: Record<string, string> = {
  variables: 'Variable',
  constants: 'Constant',
  formulas: 'Formula',
  textTemplates: 'Text Template',
  choices: 'Choice',
  dynamicChoiceSets: 'Choice Set',
  stages: 'Stage',
};

/** Top-level tags whose items have a `name` but are settings, not elements. */
const NAMED_SETTINGS = new Set(['processMetadataValues']);

export const START_KEY = '$start';

const xml = new XMLParser({
  ignoreAttributes: true,
  ignoreDeclaration: true,
  parseTagValue: false,
  trimValues: true,
  // Entities are decoded below instead: the parser caps how many it will expand,
  // and a large flow full of formulas and text templates can exceed that cap.
  processEntities: false,
});

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

function decode(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|amp|quot|apos);/g, (whole, code: string) => {
    if (code[0] !== '#') return ENTITIES[code] ?? whole;
    const point = code[1] === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
    return Number.isFinite(point) && point <= 0x10ffff ? String.fromCodePoint(point) : whole;
  });
}

function normalise(value: unknown): Json {
  if (Array.isArray(value)) return value.map(normalise);
  if (value !== null && typeof value === 'object') {
    const out: JsonObject = {};
    for (const [k, v] of Object.entries(value)) out[k] = normalise(v);
    return out;
  }
  return value === undefined || value === null ? '' : decode(String(value));
}

export const isObject = (v: Json | undefined): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export const asArray = (v: Json | undefined): Json[] =>
  v === undefined ? [] : Array.isArray(v) ? v : [v];

const str = (v: Json | undefined): string => (typeof v === 'string' ? v : '');

/** True for `connector`, `faultConnector`, `connectors`… but not `defaultConnectorLabel`. */
export function isConnectorKey(key: string, value: Json): boolean {
  if (!/[cC]onnectors?$/.test(key)) return false;
  return asArray(value).some((v) => isObject(v) && typeof v.targetReference === 'string');
}

function connectorLabel(key: string, owner: JsonObject, isTopLevel: boolean, element: JsonObject): string {
  if (!isTopLevel) return str(owner.label) || str(owner.name) || (str(owner.pathType) === 'AsyncAfterCommit' ? 'Run asynchronously' : key);
  switch (key) {
    case 'connector':
      return element.scheduledPaths !== undefined ? 'Run immediately' : '';
    case 'faultConnector':
      return 'Fault';
    case 'defaultConnector':
      return str(element.defaultConnectorLabel) || 'Default';
    case 'nextValueConnector':
      return 'For each';
    case 'noMoreValuesConnector':
      return 'After last';
    default:
      return key;
  }
}

/** Finds every connector inside an element, including those nested in outcomes, wait events and scheduled paths. */
function findConnectors(element: JsonObject): Connector[] {
  const found: Connector[] = [];
  const walk = (node: JsonObject, path: string, isTopLevel: boolean) => {
    for (const [key, value] of Object.entries(node)) {
      if (isConnectorKey(key, value)) {
        asArray(value).forEach((c, i) => {
          if (!isObject(c) || typeof c.targetReference !== 'string' || !c.targetReference) return;
          const slot = `${path}${key}${Array.isArray(value) ? `[${i}]` : ''}`;
          found.push({
            slot,
            label: connectorLabel(key, node, isTopLevel, element),
            target: c.targetReference,
            kind: key === 'faultConnector' ? 'fault' : 'normal',
          });
        });
        continue;
      }
      asArray(value).forEach((child, i) => {
        if (!isObject(child)) return;
        const id = str(child.name) || String(i);
        walk(child, `${path}${key}[${id}].`, false);
      });
    }
  };
  walk(element, '', true);
  return found;
}

const TRIGGER_TYPES: Record<string, string> = {
  RecordAfterSave: 'After save',
  RecordBeforeSave: 'Before save',
  RecordBeforeDelete: 'Before delete',
  Scheduled: 'Scheduled',
  ScheduledJourney: 'Scheduled journey',
  PlatformEvent: 'Platform event',
};

const RECORD_TRIGGERS: Record<string, string> = {
  Create: 'on create',
  Update: 'on update',
  CreateAndUpdate: 'on create or update',
  Delete: 'on delete',
};

function typeLabelOf(type: string, raw: JsonObject): string {
  if (type === 'collectionProcessors') {
    const kind = str(raw.collectionProcessorType);
    if (kind.startsWith('Sort')) return 'Collection Sort';
    if (kind.startsWith('Filter')) return 'Collection Filter';
  }
  return NODE_TYPES[type] ?? RESOURCE_TYPES[type] ?? humanise(type);
}

function subtitleOf(type: string, typeLabel: string, raw: JsonObject): string {
  const parts = [typeLabel];
  if (type === 'start') {
    parts.length = 0;
    if (raw.object) parts.push(str(raw.object));
    if (raw.triggerType) parts.push(TRIGGER_TYPES[str(raw.triggerType)] ?? str(raw.triggerType));
    if (raw.recordTriggerType) parts.push(RECORD_TRIGGERS[str(raw.recordTriggerType)] ?? str(raw.recordTriggerType));
    if (parts.length === 0) parts.push('Flow start');
  } else if (type === 'actionCalls' && raw.actionName) parts.push(str(raw.actionName));
  else if (type === 'subflows' && raw.flowName) parts.push(str(raw.flowName));
  else if (type === 'variables') {
    parts.push(`${str(raw.dataType)}${str(raw.isCollection) === 'true' ? ' collection' : ''}`);
    if (raw.objectType) parts.push(str(raw.objectType));
  } else if (type === 'formulas' && raw.dataType) parts.push(str(raw.dataType));
  else if (raw.object) parts.push(str(raw.object));
  return parts.filter(Boolean).join(' · ');
}

/** `conditionLogic` → `Condition logic`. */
export function humanise(key: string): string {
  const words = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function makeElement(key: string, name: string, type: string, raw: JsonObject, forceNode?: boolean): FlowElement {
  const typeLabel = type === 'start' ? 'Start' : typeLabelOf(type, raw);
  const connectors = findConnectors(raw);
  const isNode = forceNode ?? (type in NODE_TYPES || (!(type in RESOURCE_TYPES) && (raw.locationX !== undefined || connectors.length > 0)));
  return {
    key,
    name,
    type,
    typeLabel,
    label: type === 'start' ? 'Start' : str(raw.label) || name,
    subtitle: subtitleOf(type, typeLabel, raw),
    isNode,
    raw,
    connectors,
  };
}

/**
 * Parses the text of a `.flow-meta.xml` file. Pass `undefined` for a file that
 * does not exist on one side of the comparison; the result is an empty flow.
 */
export function parseFlow(source: string | undefined): FlowModel {
  const model: FlowModel = { label: '', settings: {}, elements: new Map() };
  if (source === undefined || source.trim() === '') return model;

  const parsed = normalise(xml.parse(source));
  const root = isObject(parsed) ? parsed.Flow : undefined;
  if (!isObject(root)) throw new Error('This file is not Salesforce Flow metadata: it has no <Flow> root element.');

  model.label = str(root.label);

  for (const [tag, value] of Object.entries(root)) {
    if (tag === 'start') {
      if (isObject(value)) model.elements.set(START_KEY, makeElement(START_KEY, 'Start', 'start', value, true));
      continue;
    }
    const items = asArray(value);
    const named = items.length > 0 && items.every((i) => isObject(i) && typeof i.name === 'string' && i.name !== '');
    if (named && !NAMED_SETTINGS.has(tag)) {
      for (const item of items as JsonObject[]) {
        const name = item.name as string;
        model.elements.set(name, makeElement(name, name, tag, item));
      }
    } else {
      model.settings[tag] = value;
    }
  }

  // Flows saved before the start element existed point at their first element instead.
  const legacyStart = str(model.settings.startElementReference);
  if (legacyStart && !model.elements.has(START_KEY)) {
    delete model.settings.startElementReference;
    model.elements.set(START_KEY, makeElement(START_KEY, 'Start', 'start', { connector: { targetReference: legacyStart } }, true));
  }

  return model;
}

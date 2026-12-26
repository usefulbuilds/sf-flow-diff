import type { Change, Json, JsonObject } from './model';
import { asArray, humanise, isConnectorKey, isObject } from './parse';

/** Wrapper tags that hold a single typed value, e.g. `<value><stringValue>New</stringValue></value>`. */
const VALUE_KEYS = new Set([
  'stringValue',
  'numberValue',
  'booleanValue',
  'dateValue',
  'dateTimeValue',
  'elementReference',
  'apexValue',
  'sobjectValue',
  'setupReference',
  'formulaExpression',
  'transformValueReference',
]);

const OPERATORS: Record<string, string> = {
  EqualTo: '=',
  NotEqualTo: '≠',
  GreaterThan: '>',
  GreaterThanOrEqualTo: '≥',
  LessThan: '<',
  LessThanOrEqualTo: '≤',
};

/** What one item of a repeated tag is called in a change description. */
const NOUNS: Record<string, string> = {
  rules: 'Outcome',
  conditions: 'Condition',
  assignmentItems: 'Assignment',
  inputAssignments: 'Set field',
  outputAssignments: 'Store field',
  filters: 'Filter',
  inputParameters: 'Input',
  outputParameters: 'Output',
  waitEvents: 'Wait event',
  scheduledPaths: 'Scheduled path',
  fields: 'Component',
  choiceReferences: 'Choice',
  queriedFields: 'Queried field',
  processMetadataValues: 'Metadata value',
  sortOptions: 'Sort option',
  stageSteps: 'Step',
  dataTypeMappings: 'Type mapping',
  entryConditions: 'Entry condition',
  exitConditions: 'Exit condition',
  transformValues: 'Transform value',
  transformValueActions: 'Mapping',
  mapItems: 'Map item',
  environments: 'Environment',
};

const LABELS: Record<string, string> = {
  apiVersion: 'API version',
  defaultConnectorLabel: 'Default outcome label',
  doesRequireRecordChangedToMeetCriteria: 'Only when record is changed to meet conditions',
};

/** Layout-only or identifying properties of an element: never reported as a change. */
const ELEMENT_SKIP = new Set(['name', 'locationX', 'locationY']);
const NAME_ONLY = new Set(['name']);
const NONE = new Set<string>();

const label = (key: string) => LABELS[key] ?? humanise(key);
const operator = (op: string) => OPERATORS[op] ?? humanise(op).toLowerCase();
const singular = (word: string) => (/[^s]s$/.test(word) ? word.slice(0, -1) : word);
const str = (v: Json | undefined) => (typeof v === 'string' ? v : '');

/** Renders a typed value wrapper as text, or undefined if it is not one. */
function formatValue(v: Json | undefined): string | undefined {
  if (v === undefined) return '';
  if (typeof v === 'string') return v;
  if (!isObject(v)) return undefined;
  const keys = Object.keys(v);
  if (keys.length !== 1) return undefined;
  const inner = v[keys[0]];
  if (!VALUE_KEYS.has(keys[0]) || typeof inner !== 'string') return undefined;
  if (keys[0] === 'stringValue') return `"${inner}"`;
  if (keys[0] === 'elementReference') return `{!${inner}}`;
  // Salesforce writes whole numbers as `50000.0`.
  if (keys[0] === 'numberValue') return inner.replace(/\.0+$/, '');
  return inner;
}

/**
 * Renders a small structure as one readable line: a typed value, a condition,
 * an assignment, a filter. Returns undefined when the structure is too rich
 * for that, so the caller descends into it instead.
 */
export function oneLine(v: Json, key: string): string | undefined {
  if (typeof v === 'string') return v !== '' && /Reference$/.test(key) ? `{!${v}}` : v;
  if (!isObject(v)) return undefined;

  const keys = Object.keys(v);
  if (keys.length === 1) {
    const simple = formatValue(v);
    if (simple !== undefined) return simple;
  }
  const only = (...allowed: string[]) => keys.every((k) => allowed.includes(k));

  if (typeof v.leftValueReference === 'string' && only('leftValueReference', 'operator', 'rightValue')) {
    const right = formatValue(v.rightValue);
    return right === undefined ? undefined : `{!${v.leftValueReference}} ${operator(str(v.operator))} ${right}`.trim();
  }
  if (typeof v.assignToReference === 'string' && typeof v.operator === 'string' && only('assignToReference', 'operator', 'value')) {
    const value = formatValue(v.value);
    if (value === undefined) return undefined;
    const verb = v.operator === 'Assign' ? '=' : operator(v.operator);
    return `{!${v.assignToReference}} ${verb} ${value}`.trim();
  }
  if (typeof v.field === 'string' && typeof v.operator === 'string' && only('field', 'operator', 'value')) {
    const value = formatValue(v.value);
    return value === undefined ? undefined : `${v.field} ${operator(v.operator)} ${value}`.trim();
  }
  if (typeof v.field === 'string' && only('field', 'value')) {
    const value = formatValue(v.value);
    return value === undefined ? undefined : `${v.field} = ${value}`;
  }
  if (typeof v.assignToReference === 'string' && typeof v.field === 'string' && only('assignToReference', 'field')) {
    return `{!${v.assignToReference}} ← ${v.field}`;
  }
  return undefined;
}

function pushLeaf(path: string[], before: string | undefined, after: string | undefined, out: Change[]): void {
  const a = before === '' ? undefined : before;
  const b = after === '' ? undefined : after;
  if (a === b) return;
  out.push({ path: path.join(' › '), before: a, after: b });
}

function diffNode(a: Json | undefined, b: Json | undefined, key: string, path: string[], out: Change[]): void {
  if (a === undefined && b === undefined) return;
  const lineA = a === undefined ? undefined : oneLine(a, key);
  const lineB = b === undefined ? undefined : oneLine(b, key);
  const aIsLeaf = a === undefined || lineA !== undefined;
  const bIsLeaf = b === undefined || lineB !== undefined;

  if (aIsLeaf && bIsLeaf) {
    pushLeaf(path, lineA, lineB, out);
    return;
  }
  // The shape changed (a plain value became a structure, or the reverse):
  // report the plain side on its own and describe the structured side in full.
  if (a !== undefined && lineA !== undefined) {
    pushLeaf(path, lineA, undefined, out);
    a = undefined;
  }
  if (b !== undefined && lineB !== undefined) {
    pushLeaf(path, undefined, lineB, out);
    b = undefined;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    diffList(asArray(a), asArray(b), key, path, out);
    return;
  }
  diffObject(isObject(a) ? a : {}, isObject(b) ? b : {}, path, out, NONE);
}

function diffObject(a: JsonObject, b: JsonObject, path: string[], out: Change[], skip: Set<string>): void {
  const keys = new Set([...Object.keys(b), ...Object.keys(a)]);
  for (const key of keys) {
    if (skip.has(key)) continue;
    const va = a[key];
    const vb = b[key];
    // Connections are compared separately, by where they lead.
    if ((va !== undefined && isConnectorKey(key, va)) || (vb !== undefined && isConnectorKey(key, vb))) continue;
    if (Array.isArray(va) || Array.isArray(vb) || key in NOUNS) diffList(asArray(va), asArray(vb), key, path, out);
    else diffNode(va, vb, key, [...path, label(key)], out);
  }
}

const hasName = (i: Json): i is JsonObject => isObject(i) && typeof i.name === 'string' && i.name !== '';
const fieldOf = (i: Json): string | undefined =>
  isObject(i) && typeof i.field === 'string' && i.field !== '' && !('operator' in i) ? i.field : undefined;
const isNameValue = (i: JsonObject | undefined) => i === undefined || Object.keys(i).every((k) => k === 'name' || k === 'value');
const isFieldValue = (i: JsonObject | undefined) => i === undefined || Object.keys(i).every((k) => k === 'field' || k === 'value');
/** True when the item's value is a structure rather than a single typed value. */
const hasRichValue = (i: JsonObject | undefined) => i !== undefined && formatValue(i.value) === undefined;
const valueText = (i: JsonObject | undefined) => (i === undefined ? undefined : formatValue(i.value) || '(empty)');

function unique(values: (string | undefined)[]): boolean {
  return new Set(values).size === values.length;
}

/**
 * Compares two versions of a repeated tag. Items are paired by API name where
 * they have one, by field name for field assignments, and otherwise by
 * position, after aligning the two lists so that an insertion in the middle
 * does not make every later item look changed.
 */
function diffList(as: Json[], bs: Json[], key: string, path: string[], out: Change[]): void {
  const all = [...as, ...bs];
  if (all.length === 0) return;
  const noun = NOUNS[key] ?? singular(label(key));

  if (all.every(hasName)) {
    const before = new Map((as as JsonObject[]).map((i) => [i.name as string, i]));
    const after = new Map((bs as JsonObject[]).map((i) => [i.name as string, i]));
    for (const name of new Set([...after.keys(), ...before.keys()])) {
      const a = before.get(name);
      const b = after.get(name);
      const itemPath = [...path, `${noun} “${str((b ?? a)!.label) || name}”`];
      if (isNameValue(a) && isNameValue(b) && !hasRichValue(a) && !hasRichValue(b)) pushLeaf(itemPath, valueText(a), valueText(b), out);
      else diffObject(a ?? {}, b ?? {}, itemPath, out, NAME_ONLY);
    }
    return;
  }

  if (all.every((i) => typeof i === 'string')) {
    const remaining = [...(bs as string[])];
    for (const value of as as string[]) {
      const at = remaining.indexOf(value);
      if (at >= 0) remaining.splice(at, 1);
      else pushLeaf([...path, noun], value, undefined, out);
    }
    for (const value of remaining) pushLeaf([...path, noun], undefined, value, out);
    return;
  }

  if (all.every((i) => fieldOf(i) !== undefined) && unique(as.map(fieldOf)) && unique(bs.map(fieldOf))) {
    const before = new Map((as as JsonObject[]).map((i) => [i.field as string, i]));
    const after = new Map((bs as JsonObject[]).map((i) => [i.field as string, i]));
    for (const field of new Set([...after.keys(), ...before.keys()])) {
      const a = before.get(field);
      const b = after.get(field);
      const itemPath = [...path, `${noun} “${field}”`];
      if (isFieldValue(a) && isFieldValue(b) && !hasRichValue(a) && !hasRichValue(b)) pushLeaf(itemPath, valueText(a), valueText(b), out);
      else diffObject(a ?? {}, b ?? {}, itemPath, out, new Set(['field']));
    }
    return;
  }

  // Positional: find the longest run of identical items, then pair up what lies between.
  const sa = as.map((i) => JSON.stringify(i));
  const sb = bs.map((i) => JSON.stringify(i));
  const n = sa.length;
  const m = sb.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = sa[i] === sb[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const anchors: [number, number][] = [];
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (sa[i] === sb[j]) anchors.push([i++, j++]);
    else if (lcs[i + 1][j] >= lcs[i][j + 1]) i++;
    else j++;
  }
  anchors.push([n, m]);

  let i = 0;
  let j = 0;
  for (const [ai, bj] of anchors) {
    const paired = Math.min(ai - i, bj - j);
    for (let k = 0; k < paired; k++) diffNode(as[i + k], bs[j + k], key, [...path, `${noun} ${j + k + 1}`], out);
    for (let x = i + paired; x < ai; x++) diffNode(as[x], undefined, key, [...path, `${noun} ${x + 1}`], out);
    for (let y = j + paired; y < bj; y++) diffNode(undefined, bs[y], key, [...path, `${noun} ${y + 1}`], out);
    i = ai + 1;
    j = bj + 1;
  }
}

/** Property-level differences between two versions of one element. Position and connections are excluded. */
export function diffProperties(before: JsonObject, after: JsonObject): Change[] {
  const out: Change[] = [];
  diffObject(before, after, [], out, ELEMENT_SKIP);
  return out;
}

/** Differences between flow-level settings. */
export function diffSettings(before: JsonObject, after: JsonObject): Change[] {
  const out: Change[] = [];
  diffObject(before, after, [], out, NONE);
  return out;
}

/** Every property of one element as readable lines, for the detail panel. */
export function describe(raw: JsonObject): Change[] {
  return diffProperties({}, raw);
}

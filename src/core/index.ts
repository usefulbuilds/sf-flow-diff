import { XMLValidator } from 'fast-xml-parser';
import { diffFlows } from './diff';
import { layoutDiff } from './layout';
import type { FlowModel, ViewModel } from './model';
import { parseFlow } from './parse';

export * from './model';
export { diffFlows } from './diff';
export { layoutDiff } from './layout';
export { parseFlow } from './parse';

export interface CompareInput {
  fileName: string;
  beforeLabel: string;
  afterLabel: string;
  /** XML text of each side; undefined when the file does not exist on that side. */
  before: string | undefined;
  after: string | undefined;
}

function read(source: string | undefined, side: string): FlowModel {
  if (source !== undefined && source.trim() !== '') {
    const valid = XMLValidator.validate(source);
    if (valid !== true) {
      throw new Error(`The ${side} version is not valid XML (line ${valid.err.line}, column ${valid.err.col}): ${valid.err.msg}`);
    }
  }
  try {
    return parseFlow(source);
  } catch (e) {
    throw new Error(`Could not read the ${side} version. ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Parses both versions, compares them and lays out the result. Never throws: problems come back in `error`. */
export function buildViewModel(input: CompareInput): ViewModel {
  const base = { fileName: input.fileName, beforeLabel: input.beforeLabel, afterLabel: input.afterLabel };
  try {
    const diff = diffFlows(read(input.before, input.beforeLabel), read(input.after, input.afterLabel));
    return { ...base, diff, layout: layoutDiff(diff) };
  } catch (e) {
    return { ...base, error: e instanceof Error ? e.message : String(e) };
  }
}

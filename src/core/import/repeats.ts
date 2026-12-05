import { MAX_PROJECT_BARS } from '../project';

export interface RepeatMeasure {
  forward?: boolean;
  backward?: number;
  endingStart?: number[];
  endingEnd?: boolean;
}

interface Ending {
  start: number;
  end: number;
  passes: number[];
}

// Expand ordinary non-nested repeat sections and numbered voltas. For an
// ambiguous structure, return null rather than silently play the wrong bars.
// Da capo / dal segno navigation is handled separately as a warning.
export function repeatOrder(measures: readonly RepeatMeasure[]): number[] | null {
  const endings: Ending[] = [];
  let ending: Ending | undefined;

  for (const [index, measure] of measures.entries()) {
    if (measure.endingStart) {
      if (ending || !measure.endingStart.length)
        return null;

      ending = { start: index, end: index, passes: measure.endingStart };
    }

    if (measure.endingEnd) {
      if (!ending)
        return null;

      endings.push({ ...ending, end: index });
      ending = undefined;
    }
  }

  if (ending)
    return null;

  const order: number[] = [];
  let cursor = 0;
  let start: number | undefined;
  const usedEndings = new Set<Ending>();

  function append(first: number, last: number, pass?: number) {
    for (let index = first; index <= last; index++) {
      const volta = endings.find(item => item.start <= index && item.end >= index);

      if (volta && pass !== undefined && !volta.passes.includes(pass))
        continue;

      order.push(index);

      if (order.length > MAX_PROJECT_BARS)
        throw Error(`Expanded repeats exceed the ${MAX_PROJECT_BARS}-bar safety limit.`);
    }
  }

  for (let index = 0; index < measures.length; index++) {
    const measure = measures[index];

    if (measure.forward) {
      if (start !== undefined)
        return null;

      start = index;
    }

    if (measure.backward === undefined)
      continue;

    const passes = measure.backward;
    const first = start ?? cursor;

    if (first < cursor || !Number.isInteger(passes) || passes < 1 || passes > 64)
      return null;

    // First endings often contain the backward repeat. Subsequent endings
    // directly after that bar belong to the same repeated section.
    let last = index;
    const contained = endings.filter(item => item.start >= first && item.end <= index);

    if (contained.length) {
      for (const item of endings) {
        if (item.start !== last + 1)
          continue;

        last = item.end;
        contained.push(item);
      }
    }

    if (endings.some(item => item.start <= last && item.end >= first && !contained.includes(item)))
      return null;

    if (measures.slice(index + 1, last + 1).some(item => item.forward || item.backward !== undefined))
      return null;

    append(cursor, first - 1);

    for (let pass = 1; pass <= passes; pass++)
      append(first, last, pass);

    contained.forEach(item => usedEndings.add(item));
    cursor = last + 1;
    start = undefined;
    index = last;
  }

  if (start !== undefined || usedEndings.size !== endings.length)
    return null;

  append(cursor, measures.length - 1);

  return order;
}

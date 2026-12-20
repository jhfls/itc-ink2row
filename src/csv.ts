import { randomUUID } from 'node:crypto';
import { open, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import process from 'node:process';
import { parse } from 'csv-parse/sync';

export const sourceColumn = '来源文件';

export function imageKey(path: string) {
  const absolute = resolve(path);
  return process.platform === 'win32'
    ? absolute.toLowerCase()
    : absolute;
}

export async function readOutput(path: string): Promise<string[][]> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return [];
    throw error;
  }

  const records: string[][] = parse(text, { bom: true, skip_empty_lines: true });
  const header = records[0];
  if (header) {
    const sourceIndex = header.indexOf(sourceColumn);
    if (sourceIndex < 0 || header.lastIndexOf(sourceColumn) !== sourceIndex || records.slice(1).some(row => !row[sourceIndex]?.trim())) {
      throw new Error(`CSV 缺少有效的“${sourceColumn}”列或记录：${path}`);
    }
  }
  return records;
}

export function mergeOutput(previous: string[][], header: string[], rows: (string[] | undefined)[]) {
  const [oldHeader = [], ...oldRows] = previous;
  const mergedHeader = [...oldHeader];
  const positions = new Map<string, number[]>();
  for (const [index, heading] of oldHeader.entries()) {
    const matches = positions.get(heading) ?? [];
    matches.push(index);
    positions.set(heading, matches);
  }
  const occurrences = new Map<string, number>();
  const newPositions = header.map((heading) => {
    const occurrence = occurrences.get(heading) ?? 0;
    occurrences.set(heading, occurrence + 1);
    const existing = positions.get(heading)?.[occurrence];
    return existing ?? mergedHeader.push(heading) - 1;
  });

  const oldSource = oldHeader.indexOf(sourceColumn);
  const rowIndices = new Map(oldRows.map((row, index) => [
    imageKey(row[oldSource]!),
    index,
  ]));
  for (const row of rows) {
    if (!row)
      continue;
    const previousIndex = rowIndices.get(imageKey(row[0]!));
    const merged = previousIndex === undefined
      ? []
      : [...oldRows[previousIndex]!];
    for (const [index, value] of row.entries()) {
      merged[newPositions[index]!] = value;
    }
    if (previousIndex === undefined)
      oldRows.push(merged);
    else
      oldRows[previousIndex] = merged;
  }

  return [
    mergedHeader,
    ...oldRows.map(row => mergedHeader.map((_, index) => row[index] ?? '')),
  ];
}

export async function writeOutput(path: string, update: (previous: string[][]) => string) {
  const lockPath = `${path}.lock`;
  const lock = await open(lockPath, 'wx');
  const tempPath = `${path}.${randomUUID()}.tmp`;
  try {
    const csv = update(await readOutput(path));
    await writeFile(tempPath, csv, { flag: 'wx' });
    await rename(tempPath, path);
  } finally {
    await unlink(tempPath).catch(() => {});
    await lock.close();
    await unlink(lockPath);
  }
}

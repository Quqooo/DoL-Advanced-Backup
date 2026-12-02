export interface ModDependency {
  modName: string;
  version: string;
}

/** 可选元数据损坏时仍允许恢复。 */
export function modDependenciesOf(value: unknown): ModDependency[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.flatMap(entry => {
    if (!entry || typeof entry.modName !== 'string' || !entry.modName || typeof entry.version !== 'string') return [];
    return [{ modName: entry.modName, version: entry.version }];
  });
}

export function modAliasesOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item !== '') : [];
}

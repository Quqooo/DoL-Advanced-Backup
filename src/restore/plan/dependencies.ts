import { MOD_HIDDEN_ADDR, modAddr, nameOfAddr } from '../../core/address';
import { modAliasesOf, modDependenciesOf, type ModDependency } from '../../core/mod-dependencies';
import { compareVersion } from '../../core/version';
import { skipsSelf } from '../mods';
import type { RestorePlan } from '../types';
import { modAddrOf } from './items';
import { prepareMirror } from './mirror';

type MatchVersion = (version: string, range: string) => boolean | undefined;
interface Provider {
  name: string;
  alias?: unknown;
  version?: string;
  enabled: boolean;
}

export interface DependencyWarning extends ModDependency {
  mod: string;
  reason: 'missing' | 'disabled' | 'version' | 'unknown';
  versions: string[];
}

/** 旧加载器未暴露范围比较接口时，仅比较可明确解释的数字版本。 */
function numericMatch(version: string, range: string): boolean | undefined {
  if (!/^v?\d+(?:\.\d+)*$/i.test(version)) return undefined;
  const branches = range.split(/\s*\|\|\s*/).map(part => part.split(/\s*&&\s*/).map(bound => {
    const match = /^(>=|<=|>|<|=|\^)?\s*(v?\d+(?:\.\d+)*)$/i.exec(bound.trim());
    if (!match) return undefined;
    const [, operator, target] = match;
    const cmp = compareVersion(version, target);
    switch (operator) {
      case '>=': return cmp >= 0;
      case '<=': return cmp <= 0;
      case '>': return cmp > 0;
      case '<': return cmp < 0;
      case '^': {
        const [major, minor = 0] = target.replace(/^v/i, '').split('.').map(Number);
        return cmp >= 0 && compareVersion(version, major === 0 ? `0.${minor + 1}` : String(major + 1)) < 0;
      }
      default: return cmp === 0;
    }
  }));
  if (branches.some(branch => branch.every(result => result === true))) return true;
  return branches.some(branch => branch.includes(undefined)) ? undefined : false;
}

export function dependencyWarnings(
  plan: RestorePlan,
  selected: ReadonlySet<string>,
  keepSelf: boolean,
  env: { game: string; loader: string; selfVersion: string; match?: MatchVersion;
    remote?: readonly Omit<Provider, 'enabled'>[] },
): DependencyWarning[] {
  const bundled = new Set(plan.local?.filter(item => item.kind === 'mod' && item.modInIdb && item.flags?.injected)
    .map(item => item.addr));
  const installed = new Set(plan.local?.filter(item => item.kind === 'mod' && !item.flags?.injected).map(item => item.addr));
  const chosen = plan.bundle.manifest.mods.items.filter(entry => {
    const addr = modAddrOf(entry);
    return selected.has(addr) && plan.available.has(addr) && !bundled.has(addr) && !skipsSelf(entry, false, env.selfVersion)
      && !(plan.mode === 'missing' && installed.has(addr));
  });
  const sources = chosen.flatMap(entry => {
    const dependencies = modDependenciesOf(entry.dependenceInfo);
    return dependencies?.length ? [{ name: entry.name, dependencies }] : [];
  });
  if (sources.length === 0) return [];

  const removed = new Set(prepareMirror(plan, selected, keepSelf).candidates.map(item => item.addr));
  const replaces = plan.mode === 'clean' || plan.mode === 'overwrite';
  const restoreHidden = selected.has(MOD_HIDDEN_ADDR) ? plan.modLists?.hidden : null;
  const hidden = new Set(restoreHidden?.map(modAddr));
  const localMods = (plan.local ?? []).filter(item => item.kind === 'mod' && !removed.has(item.addr));
  const disabled = new Set(replaces && restoreHidden ? [] : localMods.filter(item => item.flags?.disabled).map(item => item.addr));
  const providers = new Map<string, Provider>();
  for (const item of localMods) {
    providers.set(item.addr, {
      name: item.label ?? nameOfAddr(item.addr) ?? item.addr,
      alias: item.modAlias,
      ...(item.version ? { version: item.version } : {}),
      enabled: bundled.has(item.addr) ? !item.flags?.disabled
        : !item.modInIdb || (!hidden.has(item.addr) && !disabled.has(item.addr)),
    });
  }
  for (const entry of chosen) {
    const addr = modAddrOf(entry);
    providers.set(addr, {
      name: entry.name, alias: entry.alias,
      ...(typeof entry.version === 'string' && entry.version ? { version: entry.version } : {}),
      enabled: !hidden.has(addr) && !disabled.has(addr),
    });
  }

  const byName = new Map<string, Provider[]>();
  const all = [...providers.values(), ...(env.remote ?? []).map(mod => ({ ...mod, enabled: true }))];
  for (const provider of all) {
    for (const name of new Set([provider.name, ...modAliasesOf(provider.alias)])) {
      const entries = byName.get(name) ?? [];
      entries.push(provider);
      byName.set(name, entries);
    }
  }
  const match = env.match ?? numericMatch;
  const warnings: DependencyWarning[] = [];
  for (const source of sources) {
    for (const dependency of source.dependencies) {
      const { modName, version } = dependency;
      const candidates = modName === 'GameVersion' || modName === 'ModLoader'
        ? [{ enabled: true, version: modName === 'GameVersion' ? env.game : env.loader }]
        : byName.get(modName) ?? [];
      const active = candidates.filter(candidate => candidate.enabled);
      const results = active.map(candidate => typeof candidate.version === 'string' && candidate.version
        ? match(candidate.version, version) : undefined);
      // 同一名字可能有多份（不同存储名、远程与本地各一份）：只要有一份满足就算满足。
      // 没有一份满足时，只有全部都能判定为不符合才报版本不符；有读不到版本的候选就只能说无法确认。
      const reason = candidates.length === 0 ? 'missing'
        : active.length === 0 ? 'disabled'
        : results.includes(true) ? null
        : results.includes(undefined) ? 'unknown'
        : 'version';
      if (reason) {
        const versions = [...new Set(active.flatMap((candidate, index) =>
          results[index] === false && candidate.version ? [candidate.version] : []))];
        warnings.push({ ...dependency, mod: source.name, reason, versions });
      }
    }
  }
  return warnings;
}

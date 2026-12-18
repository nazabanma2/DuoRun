const levelOrder = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
const defaultLevelOrder = ['medium', 'high', 'low', 'xhigh', 'minimal', 'max', 'ultra'];
const knownLevels = new Set(levelOrder);
export const effortLabel = level => String(level || '');

function agyVariant(row) {
  if (row.family) return row.family;
  // With opaque IDs only infer known effort suffixes, never (Neon) or (Carbon).
  const match = row.name.match(/^(.+?)\s+\(([a-z]+)\)$/i);
  const level = match?.[2].toLowerCase();
  if (!knownLevels.has(level)) return {name:row.name,level:''};
  const suffix = row.id.match(/-([a-z]+)$/i)?.[1].toLowerCase();
  if (knownLevels.has(suffix) && suffix!==level) return null;
  return {name:match[1],level};
}

function agyFamilies(items) {
  const groups = new Map(), families = new Map();
  for (const row of items) {
    if (row.efforts?.length) continue;
    const variant = agyVariant(row);
    if (!variant) continue;
    const {name,level} = variant;
    if (!groups.has(name)) groups.set(name,[]);
    groups.get(name).push({row,level});
  }
  for (const [name,rows] of groups) {
    if (rows.length < 2 || new Set(rows.map(x=>x.level)).size !== rows.length) continue;
    const stems = new Set(rows.map(x=>x.row.family?.stem).filter(Boolean));
    if (stems.size > 1) continue;
    const ordered = new Map();
    for (const level of ['', ...levelOrder]) {
      const item = rows.find(x=>x.level===level);
      // The exact model ID already encodes the effort. Do not also pass --effort.
      if (item) ordered.set(level,{model:item.row.id,effort:''});
    }
    if (ordered.size !== rows.length) continue;
    const levels = new Map();
    if (!ordered.has('')) {
      const fallback = defaultLevelOrder.find(level => ordered.has(level));
      if (fallback) levels.set('', ordered.get(fallback));
    }
    for (const [level, entry] of ordered) levels.set(level, entry);
    const family = {name,levels};
    for (const {row} of rows) families.set(row.id,family);
  }
  return families;
}

export function buildModelMenu(provider,items) {
  const families = provider==='agy' ? agyFamilies(items) : new Map();
  const menu = new Map();
  for (const row of [{id:'',name:'沿用 CLI'},...items]) {
    const family = families.get(row.id);
    if (family) menu.set('@'+family.name,family);
    else {
      const levels = new Map(['',...(row.efforts || [])].map(effort=>[effort,{model:row.id,effort}]));
      menu.set(row.id,{name:row.name,levels});
    }
  }
  return menu;
}

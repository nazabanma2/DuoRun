export function parseUnifiedDiff(patch) {
  const result = [];
  let oldLine, newLine;
  for (const line of patch.replace(/\r/g,'').split('\n')) {
    const hunk = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      result.push({type:'hunk',text:line});
    } else if (oldLine !== undefined && /^[ +-]/.test(line)) {
      const type = line[0] === '+' ? 'add' : line[0] === '-' ? 'del':'ctx';
      result.push({type,oldLine:type === 'add' ? null:oldLine++,newLine:type === 'del' ? null:newLine++,text:line.slice(1)});
    }
  }
  return result;
}

function lineView(file) {
  const patch = document.createElement('div');
  patch.className = 'patch';
  for (const line of parseUnifiedDiff(file.patch)) {
    const row = document.createElement('div');
    row.className = line.type;
    for (const field of [line.oldLine,line.newLine,line.text]) {
      const span = document.createElement('span');
      span.textContent = field ?? '';
      row.append(span);
    }
    patch.append(row);
  }
  if (!patch.childElementCount) patch.textContent = file.binary ? '二进制文件，请在工作区中核对。' : '无文本差异，请在工作区中核对文件。';
  return patch;
}

export function mountDiffDrawer({root,store,api,notice}) {
  const $ = id=>document.getElementById(id);
  const files = $('diff-files'), all = $('diff-all'), apply = $('apply'), undo = $('rollback');
  const selected = new Set();
  const active = ()=>store.getState().activeSessionId;
  let epoch = 0, busy = false, canUndo = false;
  function sync() {
    const {activeMeta:meta} = store.getState();
    const blocked = !meta?.workspace?.sourceDir || busy || meta.status === 'running';
    apply.disabled = blocked || !selected.size;
    undo.disabled = blocked || !canUndo;
    all.disabled = !files.querySelector('input:enabled');
    all.checked = !all.disabled && !files.querySelector('input:enabled:not(:checked)');
    all.indeterminate = !!selected.size && !all.checked;
  }
  function row(id,f) {
    const container = document.createElement('section'), input = document.createElement('input');
    const detail = document.createElement('details'), summary = document.createElement('summary');
    const label = document.createElement('b'), stats = document.createElement('small');
    label.textContent = ({A:'+ ',M:'~ ',D:'− '}[f.status] || '') + f.path;
    stats.textContent = f.tooLarge ? '展开查看' : '+'+f.additions+'  −'+f.deletions;
    input.type = 'checkbox';
    input.disabled = !!f.tooLarge;
    input.setAttribute('aria-label','选择 '+f.path);
    input.onchange = ()=>{ if (input.checked) selected.add(f.path); else selected.delete(f.path); sync(); };
    summary.append(label,stats);
    detail.append(summary);
    detail.ontoggle = async ()=>{
      if (!detail.open || detail.childElementCount>1) return;
      try {
        if (f.tooLarge) {
          stats.textContent = '读取中…';
          const diff = await api.get('/api/sessions/'+id+'/diff?file='+encodeURIComponent(f.path));
          f = diff.files[0];
          if (!f) throw Error('文件已变化，请刷新差异');
          stats.textContent = '+'+f.additions+'  −'+f.deletions;
        }
        detail.append(lineView(f));
        input.disabled = false;
        sync();
      } catch (e) { notice(e.message); }
    };
    container.append(input,detail);
    return container;
  }
  async function refresh() {
    const id = active(), version = ++epoch;
    selected.clear();
    files.replaceChildren();
    canUndo = false;
    sync();
    if (!id) { root.hidden = true; return; }
    files.textContent = '正在比较文件…';
    try {
      const base = '/api/sessions/'+id;
      const [diff,detail] = await Promise.all([api.get(base+'/diff'),api.get(base)]);
      if (active() !== id || version !== epoch) return;
      store.setDiff(id,diff);
      canUndo = detail.backups.some(b=>!b.rolledBack);
      $('diff-count').textContent = diff.summary.total;
      files.replaceChildren(...diff.files.map(f=>row(id,f)));
      if (!diff.files.length) files.textContent = '工作区暂无变更';
      $('diff-note').textContent = detail.meta.workspace.sourceDir ?
        '回写前自动备份。仅更新文件，不提交 Git。' : '空白工作区没有回写目标，可打开文件夹查看成果。';
    } catch (e) { if (version === epoch) files.textContent = e.message; }
    sync();
  }
  async function submit(action) {
    const id = active(), paths = [...selected];
    const msg = action === 'apply' ? '确认将以下文件写入原项目？同名文件将被替换，删除项会被移除。\n\n'+paths.join('\n') :
      '撤销上一次回写？原项目中后来手动修改过的文件会阻止整批撤销。';
    if (busy || !id || !confirm(msg)) return;
    busy = true;
    sync();
    try {
      await api.post('/api/sessions/'+id+'/'+action,{files:paths,previewId:store.getState().diff?.previewId,confirm:true});
      notice(action === 'apply' ? '已回写并保存备份':'已撤销上一次回写');
      if (id === active()) await refresh();
    } catch (e) {
      if (e.data?.conflicts) alert('以下文件已手动修改，本次未撤销任何文件。\n'+e.data.conflicts.join('\n'));
      else notice(e.message);
    } finally { busy = false; sync(); }
  }
  all.onchange = ()=>{
    const value = all.checked;
    for (const box of files.querySelectorAll('input:enabled')) { box.checked=value; box.onchange(); }
  };
  apply.onclick = ()=>submit('apply');
  undo.onclick = ()=>submit('rollback');
  $('diff-refresh').onclick = refresh;
  $('diff-close').onclick = ()=>{root.hidden=true; $('diff-toggle').setAttribute('aria-expanded','false');};
  $('diff-toggle').onclick = ()=>{
    if (!root.hidden) return $('diff-close').click();
    root.hidden=false;
    $('diff-toggle').setAttribute('aria-expanded','true');
    refresh();
  };
  store.subscribe((s,type,id)=>{
    if (root.hidden) return;
    if (type === 'select' || (id === active() && type === 'diff.updated')) refresh();
    if (type === 'session.updated') sync();
  });
}

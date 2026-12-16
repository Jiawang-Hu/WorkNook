'use strict'

const projectOwners=['个人','公司']
const ownerIcon=owner=>owner==='公司'?'office':'user'
const projectOwner=r=>projectOwners.includes(r.user)?r.user:projectOwners[0]

// Searching previews a match. Clearing it returns to the last explicit choice.
let projectBeforeSearch
function projectSelection(selected,searching,refresh){
 if(refresh)projectBeforeSearch=undefined
 if(searching){
  projectBeforeSearch??=selected
  return selected
 }
 const target=projectBeforeSearch??selected
 projectBeforeSearch=undefined
 return target
}
function rememberProjectChoice(r){
 if(projectBeforeSearch!==undefined)projectBeforeSearch=r.id
 collapsedGroups.project.delete(projectOwner(r))
}

// Keep the two destinations visible even when one is empty. Searches only
// show groups containing a match. Never reorder the stored records.
function projectGroups(rows,query='',filter=''){
 const groups=projectOwners.filter(owner=>!filter||owner===filter).map(owner=>({owner,entries:[]}))
 for(const r of rows){
  const group=groups.find(g=>g.owner===projectOwner(r))
  if(!group)continue
  if(query&&![r.name,group.owner+'项目',r.url,r.note].some(text=>text?.toLowerCase().includes(query)))continue
  group.entries.push({r})
 }
 return query?groups.filter(group=>group.entries.length):groups
}

function projectHost(r){
 if(!r.url)return ''
 try{return new URL(r.url).host}catch{return ''}
}
function projectRow(r,selected){
 const host=projectHost(r)
 const hint=[r.name,host].filter(Boolean).join(' · ')
 return `<div class="actionRow">
  <button class="item ${selected?'selected':''}" data-act="select" data-id="${esc(r.id)}" title="${esc(hint)}" aria-pressed="${selected}">
   ${logo(r,32)}
   <span class="truncate"><b>${esc(r.name)}</b>${host?`<small>${esc(host)}</small>`:''}</span>
  </button>
  ${rowMore(r.id,hint)}
 </div>`
}
function projectList(groups,selected,searching){
 return groups.map(({owner,entries})=>{
  const rows=entries.map(({r})=>projectRow(r,r.id===selected)).join('')
  const title=owner+'项目'
  const heading=`${icon(ownerIcon(owner),18,'ownerIcon')}<strong>${title}</strong><span class="projectCount">${entries.length}</span>`
  const add=button('new','plus','新建'+title,'',17,`data-id="${owner}"`)
  return collapsibleGroup('project',owner,heading,add,rows||'<p class="emptyGroup">暂无项目</p>',searching)
 }).join('')
}
function projectDetail(r){
 const owner=projectOwner(r)
 const site=r.url?detailField('globe','网址',`<button class="link" data-act="open" title="在 WorkNook 中打开"><bdi dir="ltr">${esc(r.url)}</bdi></button>`,button('copy','copy','复制网址','',18,'data-key="url"')):''
 const note=r.note?detailField('note','备注',`<div class="note">${esc(r.note)}</div>`):''
 return `<div class="detail sheet projectDetail">
  <div class="heading">${logo(r,54)}
   <div class="projectTitle"><h1 title="${esc(r.name)}">${esc(r.name)}</h1>
    <div class="ownerLabel">${icon(ownerIcon(owner),16)}${owner}项目</div>
   </div>
  </div>
  ${site||note?`<div class="projectFields">${site}${note}</div>`:''}
  <div class="actions">
   <button class="${site?'outline':'primary'}" data-act="edit">${icon('edit',16)}编辑项目</button>
   ${site?`<button class="primary" data-act="open" title="在 WorkNook 中打开网站">访问网站${icon('arrow',17)}</button>`:''}
  </div>
 </div>`
}

function projectInputs(r,owner){
 const choices=projectOwners.map(value=>`<label>
  <input type="radio" name="owner" value="${value}" ${owner===value?'checked':''}>
  <span>${icon(ownerIcon(value),16)}${value}</span>
 </label>`).join('')
 return `<div class="pair">
  ${input('name','项目名称',r?.name,'输入项目名称','required')}
  <div class="control ownerField"><span id="ownerLabel">归属</span>
   <div class="ownerChoices" role="radiogroup" aria-labelledby="ownerLabel">${choices}</div>
  </div>
 </div>
 ${input('url','域名或网址（选填）',r?.url,'example.com','spellcheck="false" autocapitalize="none"')}
 <label class="control">备注（选填）<textarea id="note" maxlength="20000" placeholder="记录项目用途或其他说明">${esc(r?.note)}</textarea></label>`
}

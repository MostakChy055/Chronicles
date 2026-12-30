'use strict';
const months=['January','February','March','April','May','June','July','August','September','October','November','December'];
const $=id=>document.getElementById(id);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let selectedImage=null,imagePreviewUrl=null,imageDialogGeneration=0;
let review=null,reviewEpoch=0,reviewRequest=0,reviewBusy=false;
let yearInfo=null,yearInfoRequest=0,editingYear=null,compareState=null;
let years=[],yearPage={has_previous:false,has_next:false},yearPageRequest=0,selectedYear=null,events=[],eventCursor=null,hasMore=false,editingEvent=null,editingLink=null,graphInstance=null,graphLinks=new Map(),graphCursors=new Map(),graphLoads=new Map(),graphGeneration=0,activeView='timeline',socket=null;
async function api(path,options={}){let res;try{res=await fetch(path,options)}catch{throw Error('Cannot reach the server. Check that Chronicle is running.')}if(!res.ok){let message;try{message=(await res.json()).error}catch{}const error=Error(message||`Request failed (${res.status})`);error.status=res.status;throw error}return res.status===204?null:res.json()}
const send=(path,method,data)=>api(path,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
function showError(e){alert(e.message||String(e))}
async function loadStats(){const stats=await api('/api/stats');$('stat-years').textContent=stats.years;$('stat-events').textContent=stats.events;$('stat-connections').textContent=stats.connections;$('connection-count').textContent=stats.connections}
let statsTimer=null;
function scheduleStats(){clearTimeout(statsTimer);statsTimer=setTimeout(()=>loadStats().catch(console.error),100)}
async function loadYearPage(query=''){
 const request=++yearPageRequest;
 const page=await api(`/api/years${query}`);
 if(request!==yearPageRequest)return false;
 years=page.years;yearPage=page;renderTimeline();return true;
}
async function refreshVisibleYears(){if(years.length)await loadYearPage(`?after=${years[0]-1}`);else await loadYearPage()}
async function loadEvents(append=false){
 if(activeView==='review'){await refreshReviewEvents();return}
 if(selectedYear===null){events=[];eventCursor=null;hasMore=false;renderDetail();return}
 const requested=selectedYear,cursor=append?eventCursor:null;if(append&&!cursor)return;
 const data=await api(`/api/events?year=${requested}${cursor?'&after='+encodeURIComponent(JSON.stringify(cursor)):''}`);
 if(requested===selectedYear){events=append?[...events,...data.events]:data.events;eventCursor=data.next_cursor;hasMore=!!eventCursor;renderDetail()}
}
async function loadYearInfo(){
 const year=selectedYear,request=++yearInfoRequest;
 if(year===null){yearInfo=null;return}
 const info=await api(`/api/years/${year}`);
 if(request===yearInfoRequest&&selectedYear===year){yearInfo=info;renderDetail()}
}
function renderTimeline(){ $('timeline').innerHTML=years.length?years.map(y=>`<div class="year-row ${y===selectedYear?'selected':''}"><span class="year-dot"></span><button class="year-button" data-year="${y}" aria-pressed="${y===selectedYear}"><span class="year-number">${y}</span><span class="year-summary">Explore this chapter</span><span class="arrow">›</span></button></div>`).join(''):'<div class="empty"><strong>Your story starts here.</strong>Add a year or an event to begin your timeline.</div>';$('previous-years').hidden=!yearPage.has_previous;$('next-years').hidden=!yearPage.has_next; }
function renderYearOptions(){ $('graph-year').value=selectedYear??'';updateGraphExpand();$('graph-message').textContent=years.length?'':'Add a year to start your graph.' }
function setupYearSearch(id){const field=$(id),list=$(id+'-options');let timer=0,request=0;field.addEventListener('input',()=>{clearTimeout(timer);const value=field.value.trim(),serial=++request;if(!/^\d{1,4}$/.test(value)){list.innerHTML='';return}timer=setTimeout(async()=>{try{const result=await api(`/api/years?search=${encodeURIComponent(value)}`);if(serial===request&&field.value.trim()===value)list.innerHTML=result.years.map(y=>`<option value="${y}"></option>`).join('')}catch(error){console.error(error)}},180)})}
async function yearExists(year){if(!Number.isInteger(year)||year<1||year>9999)return false;const result=await api(`/api/years?search=${year}`);return result.years.includes(year)}
function dateLabel(e){return e.month?`${e.day?e.day+' ':''}${months[e.month-1]} ${e.year}`:String(e.year)}
function renderDetail(){
 if(selectedYear===null){$('detail-content').innerHTML=activeView==='review'?'<div class="eyebrow muted">DAILY REVIEW</div><div class="detail-year">✳</div><p class="detail-empty">Your review events will appear here.</p>':'<div class="eyebrow muted">YEAR IN FOCUS</div><div class="detail-year">✳</div><p class="detail-empty">Select a year to see its events and connections.</p>';return}
 $('detail-content').innerHTML=`<div class="detail-top"><div class="eyebrow">✦ &nbsp; YEAR IN FOCUS</div><span class="detail-menu">✳</span></div><div class="detail-year">${selectedYear}</div><div class="detail-sub">${activeView==='review'?`${events.length} ${events.length===1?'event':'events'} revealed`:yearInfo?.year===selectedYear?`${yearInfo.event_count} ${yearInfo.event_count===1?'event':'events'} in this chapter`:'Loading year…'}</div><div class="year-summary-line">${yearInfo?.year===selectedYear&&yearInfo.description?`<p class="year-description">${esc(yearInfo.description)}</p>`:'<span></span>'}<button id="edit-year-description" class="year-edit" ${yearInfo?.year===selectedYear?'':'disabled'} aria-label="Edit description for ${selectedYear}">✎ Edit</button></div><div class="year-actions"><button id="compare-years" class="button secondary" type="button">⇄ Compare years</button></div><hr class="detail-divider"><div class="detail-heading"><span>THE STORIES</span>${activeView==='review'?'': '<button id="detail-add">＋ Add event</button>'}</div>${events.length?events.map(e=>`<article class="event-card"><button type="button" class="event-card-open" data-open-event="${esc(e.id)}" aria-label="View ${esc(e.title)}">${e.image_id?`<img loading="lazy" src="/api/images/${esc(e.image_id)}" alt="">`:''}<span class="event-body"><span class="event-date">${esc(dateLabel(e))}</span><span class="event-title">${esc(e.title)}</span>${e.notes?`<span class="event-notes">${esc(e.notes)}</span>`:''}</span></button><div class="event-actions"><button class="text-button" data-edit="${esc(e.id)}">Edit event</button><button class="text-button delete" data-delete="${esc(e.id)}">Delete</button>${e.image_id?`<button class="text-button delete" data-remove-image="${esc(e.id)}">Remove image</button>`:''}</div></article>`).join(''):(activeView==='review'?'<p class="detail-empty">Think about this year, then reveal its first event.</p>':'<p class="detail-empty">No stories here yet. Add an event to bring this year to life.</p>')}${activeView!=='review'&&hasMore?'<button id="more-events" class="button secondary">Load more events</button>':''}<hr class="detail-divider"><div class="detail-heading"><span>CONNECTED YEARS</span><button id="detail-connect">＋ Connect</button></div><p class="detail-empty">Explore and edit connections in the graph.</p>`;
 $('edit-year-description').onclick=openYearDescription;$('compare-years').onclick=openComparison;
 if($('detail-add'))$('detail-add').onclick=()=>openEvent();$('detail-connect').onclick=()=>openLink();if($('more-events'))$('more-events').onclick=()=>loadEvents(true).catch(showError)
}
function openEventDetails(event){
 if(!event)return;
 $('event-details-content').innerHTML=`<div class="dialog-head"><div><div class="eyebrow muted">EVENT DETAILS</div><h2 id="event-details-title">${esc(event.title)}</h2></div><button type="button" id="close-event-details" class="icon-button" aria-label="Close">×</button></div><p class="event-details-date">${esc(dateLabel(event))}</p>${event.image_id?`<img class="event-details-image" src="/api/images/${esc(event.image_id)}" alt="Image for ${esc(event.title)}">`:''}${event.notes?`<p class="event-details-notes">${esc(event.notes)}</p>`:'<p class="detail-empty">No notes added yet.</p>'}<div class="dialog-actions"><button type="button" id="event-details-close" class="button secondary">Close</button><button type="button" id="event-details-edit" class="button primary">Edit event</button></div>`;
 const dialog=$('event-details-dialog');
 $('close-event-details').onclick=() => dialog.close();$('event-details-close').onclick=() => dialog.close();
 $('event-details-edit').onclick=()=>{dialog.close();openEvent(event)};
 dialog.showModal();
}
async function selectYear(year,focusGraph=false){if(selectedYear!==year){events=[];yearInfo=null;eventCursor=null;hasMore=false}selectedYear=year;renderTimeline();renderYearOptions();renderDetail();await Promise.all([loadEvents(),loadYearInfo()]);if(focusGraph&&activeView==='connections')await showGraph(year,true)}

function openYearDescription(){
 if(!yearInfo||yearInfo.year!==selectedYear)return;
 editingYear={year:yearInfo.year,version:yearInfo.version};
 $('year-description-form').reset();$('year-description-title').textContent=`Edit ${yearInfo.year}`;
 $('year-description-input').value=yearInfo.description;$('year-description-error').hidden=true;
 $('year-description-dialog').showModal();$('year-description-input').focus();
}
$('year-description-form').onsubmit=async event=>{
 event.preventDefault();if(!editingYear)return;const savedYear=editingYear.year;
 const button=$('year-description-form').querySelector('[type=submit]');button.disabled=true;$('year-description-error').hidden=true;
 try{
  await send(`/api/years/${savedYear}`,'PATCH',{description:$('year-description-input').value,version:editingYear.version});
  $('year-description-dialog').close();editingYear=null;
  if(selectedYear===savedYear)await loadYearInfo();
 }catch(error){$('year-description-error').textContent=error.message;$('year-description-error').hidden=false}
 finally{button.disabled=false}
};
function renderCompareColumn(side){
 if(!compareState)return;
 const column=compareState[side],container=$(side==='first'?'compare-first':'compare-second');
 if(!column){container.innerHTML='<p class="compare-loading">Choose another year to compare.</p>';return}
 const info=column.info;
 if(!info){container.innerHTML=column.error?`<div class="compare-year-title">${column.year}</div><p class="compare-loading">${esc(column.error)}</p>`:`<p class="compare-loading">Loading ${column.year}…</p>`;return}
 container.innerHTML=`<div class="compare-year-title">${info.year}</div><p class="compare-count">${info.event_count} ${info.event_count===1?'event':'events'}</p>${info.description?`<p class="compare-description">${esc(info.description)}</p>`:''}<div class="compare-events">${column.events.length?column.events.map(event=>`<button class="compare-event" type="button" data-compare-event="${esc(event.id)}" data-compare-side="${side}">${event.image_id?`<img loading="lazy" src="/api/images/${esc(event.image_id)}" alt="">`:''}<span>${esc(dateLabel(event))}</span><strong>${esc(event.title)}</strong>${event.notes?`<span class="compare-note">${esc(event.notes.length>220?event.notes.slice(0,220)+'…':event.notes)}</span>`:''}</button>`).join(''):'<p class="compare-loading">No events saved for this year.</p>'}${column.cursor?`<button type="button" class="button secondary compare-more" data-compare-more="${side}" ${column.loading?'disabled':''}>${column.loading?'Loading…':'Load more events'}</button>`:''}</div>`;
}
async function loadCompareColumn(side,year,append=false){
 const state=compareState;if(!state)return;
 let column=state[side];
 if(append&&(!column||!column.cursor||column.loading))return;
 const previousCount=!append&&column?.year===year?column.events.length:0;
 if(!append){column={year,info:null,events:[],cursor:null,loading:true,error:null,request:0};state[side]=column}else column.loading=true;
 const request=++column.request;renderCompareColumn(side);
 try{
  let info=column.info,cursor=append?column.cursor:null,items=append?[...column.events]:[];
  if(!append)info=await api(`/api/years/${year}`);
  do{
   const page=await api(`/api/events?year=${year}${cursor?'&after='+encodeURIComponent(JSON.stringify(cursor)):''}`);
   if(compareState!==state||state[side]!==column||column.request!==request)return;
   items.push(...page.events);cursor=page.next_cursor;
  }while(!append&&cursor&&items.length<previousCount);
  if(compareState!==state||state[side]!==column||column.request!==request)return;
  column.info=info;column.events=items;column.cursor=cursor;column.loading=false;renderCompareColumn(side);
 }catch(error){
  if(compareState!==state||state[side]!==column||column.request!==request)return;
  column.loading=false;column.error=error.status===404?'No saved year found. Choose another year.':error.message;
  if(column.info){$('compare-error').textContent=column.error;$('compare-error').hidden=false}renderCompareColumn(side);
 }
}
function openComparison(){
 if(selectedYear===null)return;
 const year=selectedYear,other=year>10?year-10:null;
 compareState={first:null,second:null};$('compare-error').hidden=true;$('compare-year').value=other??'';
 renderCompareColumn('first');renderCompareColumn('second');$('compare-dialog').showModal();
 loadCompareColumn('first',year);if(other!==null)loadCompareColumn('second',other);
}
$('compare-form').onsubmit=event=>{
 event.preventDefault();if(!compareState?.first)return;
 const other=Number($('compare-year').value);
 if(!Number.isInteger(other)||other<1||other>9999){$('compare-error').textContent='Enter a year between 1 and 9999.';$('compare-error').hidden=false;return}
 if(other===compareState.first.year){$('compare-error').textContent='Choose a different year to compare.';$('compare-error').hidden=false;return}
 $('compare-error').hidden=true;loadCompareColumn('second',other);
};
$('compare-dialog').addEventListener('click',event=>{
 const more=event.target.closest('[data-compare-more]'),open=event.target.closest('[data-compare-event]');
 if(more){const side=more.dataset.compareMore,column=compareState?.[side];if(column)loadCompareColumn(side,column.year,true)}
 if(open){const column=compareState?.[open.dataset.compareSide];const selected=column?.events.find(item=>item.id===open.dataset.compareEvent);if(selected)openEventDetails(selected)}
});
$('compare-dialog').addEventListener('close',()=>{compareState=null});
async function refreshComparison(message){
 const state=compareState;if(!state)return;
 const affected=['first','second'].filter(side=>state[side]&&(message.year===null||message.year===state[side].year));
 await Promise.all(affected.map(side=>loadCompareColumn(side,state[side].year)));
}
const IMAGE_TYPES=new Set(['image/jpeg','image/png','image/gif','image/webp']);
function clearImageSelection(){
 selectedImage=null;
 if(imagePreviewUrl){URL.revokeObjectURL(imagePreviewUrl);imagePreviewUrl=null}
 $('event-image').value='';$('image-preview').removeAttribute('src');
 $('image-selection').hidden=true;$('image-status').textContent='';
 $('image-error').hidden=true;$('image-error').textContent='';
}
function chooseImage(file,source){
 if(!IMAGE_TYPES.has(file.type)||file.size===0||file.size>10*1024*1024){
  $('event-image').value='';
  $('image-error').textContent=file.size>10*1024*1024?'Image must be at most 10 MiB.':'Choose a JPEG, PNG, GIF or WebP image.';
  $('image-error').hidden=false;return;
 }
 clearImageSelection();selectedImage=file;
 imagePreviewUrl=URL.createObjectURL(file);$('image-preview').src=imagePreviewUrl;
 $('image-status').textContent=source==='clipboard'?'Screenshot pasted and ready to save.':`Selected: ${file.name}`;
 $('image-selection').hidden=false;
}
$('event-image').addEventListener('change',e=>{const file=e.target.files[0];if(file)chooseImage(file,'file')});
$('paste-image-button').addEventListener('click',async()=>{
 const button=$('paste-image-button'),generation=imageDialogGeneration;
 if(!navigator.clipboard?.read){$('image-error').textContent='Clipboard access is unavailable. Copy the image and press Ctrl+V in the form.';$('image-error').hidden=false;return}
 button.disabled=true;$('image-error').hidden=true;
 try{
  const items=await navigator.clipboard.read();
  const item=items.find(entry=>entry.types.some(type=>IMAGE_TYPES.has(type.toLowerCase())));
  if(!item)throw new Error('No supported image found in the clipboard. Copy a JPEG, PNG, GIF or WebP image first.');
  const type=item.types.find(value=>IMAGE_TYPES.has(value.toLowerCase()));
  const blob=await item.getType(type);
  if(!$('event-dialog').open||generation!==imageDialogGeneration)return;
  const extension={'image/jpeg':'jpg','image/png':'png','image/gif':'gif','image/webp':'webp'}[type.toLowerCase()];
  chooseImage(new File([blob],`clipboard.${extension}`,{type:type.toLowerCase()}),'clipboard');
 }catch(error){
  if(!$('event-dialog').open||generation!==imageDialogGeneration)return;
  $('image-error').textContent=error.name==='NotAllowedError'?'Clipboard access was denied. Allow access in your browser or press Ctrl+V in the form.':(error.message||'Could not read the clipboard. Try pressing Ctrl+V in the form.');
  $('image-error').hidden=false;
 }finally{button.disabled=false}
});

// Capture paste across the whole dialog, even when focus is on a button or file input.
document.addEventListener('paste',e=>{
 if(!$('event-dialog').open||!e.clipboardData)return;
 const clipboard=e.clipboardData;
 const imageItem=Array.from(clipboard.items||[]).find(item=>item.kind==='file'&&(item.type||'').toLowerCase().startsWith('image/'));
 const file=imageItem?.getAsFile()||Array.from(clipboard.files||[]).find(item=>(item.type||'').toLowerCase().startsWith('image/'));
 if(!file)return; // Leave ordinary text paste unchanged.
 e.preventDefault();chooseImage(file,'clipboard');
},true);
$('clear-image-selection').addEventListener('click',clearImageSelection);
$('event-dialog').addEventListener('close',()=>{imageDialogGeneration++;clearImageSelection()});
function openEvent(e=null){editingEvent=e;$('event-form').reset();clearImageSelection();$('event-dialog-title').textContent=e?'Edit this moment':'A moment in time';$('event-year').value=e?.year||selectedYear||'';$('event-month').value=e?.month||'';$('event-day').value=e?.day||'';$('event-title').value=e?.title||'';$('event-notes').value=e?.notes||'';$('image-hint').textContent=e?.image_id?'Your current image stays unless you select or paste a replacement.':'JPEG, PNG, GIF or WebP, up to 10 MiB.';$('event-dialog').showModal()}
function openLink(link=null){if(Number($('stat-years').textContent)<2){alert('Add at least two years before creating a connection.');return}editingLink=link;$('connection-from').value=link?.from_year||selectedYear||'';$('connection-to').value=link?.to_year||'';$('connection-note').value=link?.note||'';$('connection-dialog-title').textContent=link?'Edit connection':'Make a connection';$('delete-connection').hidden=!link;$('connection-dialog').showModal()}
function createGraph(){if(graphInstance)return;if(typeof cytoscape==='undefined'){ $('graph-message').textContent='The graph library could not be loaded.';return}graphInstance=cytoscape({container:$('graph'),elements:[],style:[{selector:'node',style:{'background-color':'#789276','label':'data(label)','color':'#354b38','font-size':15,'text-valign':'center','text-halign':'center','width':62,'height':62,'border-width':6,'border-color':'#e4ebdf'}},{selector:'edge',style:{'width':2,'line-color':'#a4b59c','curve-style':'bezier','target-arrow-shape':'triangle','target-arrow-color':'#a4b59c','label':'data(label)','font-size':10,'color':'#74866f','text-background-color':'#fcfbf6','text-background-opacity':1,'text-background-padding':3}},{selector:':selected',style:{'background-color':'#506c53','line-color':'#526c53','target-arrow-color':'#526c53','border-color':'#cedcc9'}}],layout:{name:'preset'},minZoom:.2,maxZoom:3});graphInstance.on('tap','node',async e=>{try{await selectYear(Number(e.target.id()))}catch(err){showError(err)}});graphInstance.on('tap','edge',e=>{const link=graphLinks.get(e.target.id());if(link)openLink(link)})}
function updateGraphExpand(){const cursor=graphCursors.get(selectedYear);const button=$('graph-expand');if(!button)return;button.disabled=selectedYear===null||cursor===null;button.textContent=cursor?'Load more connections':'Expand selected year'}
async function showGraph(year,reset=false){
 createGraph();if(!graphInstance||!year)return;
 if(reset){graphGeneration++;graphLinks.clear();graphCursors.clear();graphLoads.clear();graphInstance.elements().remove()}
 const generation=graphGeneration;
 const cursor=graphCursors.get(year);if(cursor===null){updateGraphExpand();return}
 const data=await api(`/api/graph?year=${year}${cursor?'&after='+encodeURIComponent(cursor):''}`);
 if(generation!==graphGeneration)return;
 graphCursors.set(year,data.next_cursor);graphLoads.set(year,(graphLoads.get(year)||0)+1);const nodes=new Set([year]);
 for(const link of data.connections){nodes.add(link.from_year);nodes.add(link.to_year);graphLinks.set(link.id,link)}
 for(const y of nodes){const id=String(y);if(!graphInstance.getElementById(id).length)graphInstance.add({group:'nodes',data:{id,label:id}})}
 for(const l of data.connections){const id=l.id;if(!graphInstance.getElementById(id).length)graphInstance.add({group:'edges',data:{id,source:String(l.from_year),target:String(l.to_year),label:l.note?l.note.slice(0,35):''}});else graphInstance.getElementById(id).data('label',l.note?l.note.slice(0,35):'')}
 $('graph-connection').innerHTML=[...graphLinks.values()].map(l=>`<option value="${esc(l.id)}">${l.from_year} → ${l.to_year}${l.note?' · '+esc(l.note.slice(0,40)):''}</option>`).join('');
 $('edit-graph-connection').disabled=graphLinks.size===0;updateGraphExpand();
 graphInstance.layout({name:'cose',animate:false,fit:true,padding:40}).run();graphInstance.resize()
}
async function refreshGraph(){
 if(activeView!=='connections'||selectedYear===null)return;
 const loaded=[...graphLoads.entries()];if(!loaded.length){await showGraph(selectedYear,true);return}
 let reset=true;for(const [year,count] of loaded){for(let i=0;i<count;i++){if(!reset&&graphCursors.get(year)===null)break;await showGraph(year,reset);reset=false}}
}
function localReviewDate(){const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`}
function renderReview(){
 const button=$('review-reveal');
 if(!review){$('review-year').textContent='—';$('review-description').textContent='Finding a year for you…';button.disabled=true;$('review-progress').textContent='';return}
 $('review-year').textContent=review.year??'—';
 if(review.year===null){$('review-description').textContent='Add an event to your timeline to start a daily review.';button.disabled=true;$('review-progress').textContent='';return}
 $('review-description').textContent='What happened in this year? Take a moment to remember before revealing the events.';
 const complete=review.started&&!review.canFetch&&review.queue.length===0;
 button.disabled=reviewBusy||complete;
 button.textContent=complete?'All events revealed':events.length?'Reveal next event':'Reveal first event';
 $('review-progress').textContent=complete?'You have revealed every event for this year.':events.length?`${events.length} ${events.length===1?'event':'events'} revealed.`:'';
}
async function enterReview(){
 const request=++reviewRequest;reviewEpoch++;review=null;reviewBusy=false;selectedYear=null;yearInfo=null;events=[];hasMore=false;renderTimeline();renderYearOptions();renderDetail();renderReview();
 const day=localReviewDate();
 try{
  const chosen=await send('/api/daily-review','POST',{date:day});
  if(request!==reviewRequest||activeView!=='review')return;
  review={day,year:chosen.year,queue:[],cursor:null,canFetch:true,started:false};selectedYear=chosen.year;
  if(selectedYear!==null)await Promise.all([loadYearPage(`?around=${selectedYear}`),loadYearInfo()]);
  if(request!==reviewRequest||activeView!=='review')return;
  renderTimeline();renderYearOptions();renderDetail();renderReview();
 }catch(error){if(request!==reviewRequest||activeView!=='review')return;$('review-description').textContent='Could not load today’s review. Please try again.';showError(error)}
}
async function revealReviewEvent(){
 if(reviewBusy||activeView!=='review'||!review)return;
 if(review.day!==localReviewDate()){await enterReview();return}
 if(review.year===null)return;
 const current=review,epoch=reviewEpoch;reviewBusy=true;renderReview();
 try{
  while(current.queue.length===0&&current.canFetch){
   const query=current.cursor?'&after='+encodeURIComponent(JSON.stringify(current.cursor)):'';
   const page=await api(`/api/events?year=${current.year}${query}`);
   if(activeView!=='review'||review!==current||reviewEpoch!==epoch)return;
   const shown=new Set(events.map(e=>e.id));current.queue=page.events.filter(e=>!shown.has(e.id));
   current.cursor=page.next_cursor;current.canFetch=!!page.next_cursor;current.started=true;
  }
  if(current.queue.length){events.push(current.queue.shift());renderDetail()}
 }catch(error){if(activeView==='review'&&review===current)showError(error)}finally{if(review===current&&reviewEpoch===epoch){reviewBusy=false;renderReview()}}
}
async function refreshReviewEvents(){
 if(!review||review.year===null){if(activeView==='review'&&review&&review.year===null)await enterReview();return}
 const current=review,epoch=++reviewEpoch;reviewBusy=false;
 if(current.day!==localReviewDate()){await enterReview();return}
 const chosen=await send('/api/daily-review','POST',{date:current.day});
 if(activeView!=='review'||review!==current||epoch!==reviewEpoch)return;
 if(chosen.year!==current.year){await enterReview();return}
 // Keep only already-revealed cards visible; never reveal an additional card on refresh.
 const shown=await Promise.all(events.map(async event=>{try{return await api(`/api/events/${event.id}`)}catch(error){if(error.status===404)return null;throw error}}));
 if(activeView!=='review'||review!==current||epoch!==reviewEpoch)return;
 events=shown.filter(event=>event&&event.year===current.year);current.queue=[];current.cursor=null;current.canFetch=true;current.started=false;
 renderDetail();renderReview();
}
$('review-reveal').onclick=revealReviewEvent;
setInterval(()=>{if(activeView==='review'&&review&&review.day!==localReviewDate())enterReview()},60000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&activeView==='review'&&review&&review.day!==localReviewDate())enterReview()});
let connectedBefore=false;
function startSocket(){socket=new WebSocket(`${location.protocol==='https:'?'wss:':'ws:'}//${location.host}/api/updates`);socket.onmessage=async e=>{try{const m=JSON.parse(e.data);if(m.type==='year-created'){await refreshVisibleYears();scheduleStats()}if(m.type==='year-updated'&&m.year===selectedYear)await loadYearInfo();if(m.type.startsWith('event-')&&activeView==='review'&&review?.year===null)await enterReview();else if(m.type.startsWith('event-')&&(m.year===null||m.year===selectedYear))await loadEvents();if(m.type.startsWith('event-')&&(m.year===null||m.year===selectedYear)&&selectedYear!==null)await loadYearInfo();if(m.type==='event-created'||m.type==='event-deleted')scheduleStats();if((m.type.startsWith('event-')||m.type==='year-updated')&&compareState&&$('compare-dialog').open)await refreshComparison(m);if(m.type.startsWith('connection-')){if(m.type!=='connection-updated')scheduleStats();await refreshGraph()}if(m.type==='resync'){await refreshVisibleYears();await loadStats();await loadEvents();await loadYearInfo();await refreshGraph()}}catch(err){console.error(err)}};socket.onopen=async()=>{if(!connectedBefore){connectedBefore=true;return}try{await refreshVisibleYears();await loadStats();await loadEvents();await loadYearInfo();await refreshGraph()}catch(err){console.error(err)}};socket.onclose=()=>setTimeout(startSocket,2000);socket.onerror=()=>socket.close()}
['graph-year','connection-from','connection-to','compare-year'].forEach(setupYearSearch);
months.forEach((m,i)=>$('event-month').add(new Option(m,i+1)));
$('add-event').onclick=()=>openEvent();$('add-year').onclick=()=>{$('year-form').reset();$('year-dialog').showModal()};$('add-connection').onclick=()=>openLink();document.querySelectorAll('.close-dialog').forEach(b=>b.onclick=()=>b.closest('dialog').close());
document.querySelectorAll('.nav-item').forEach(b=>b.onclick=async()=>{
 const previous=activeView;activeView=b.dataset.view;
 document.querySelectorAll('.nav-item').forEach(n=>n.classList.toggle('active',n===b));
 $('timeline-view').hidden=activeView!=='timeline';$('connections-view').hidden=activeView!=='connections';$('review-view').hidden=activeView!=='review';$('crumb').textContent=activeView==='review'?'DAILY REVIEW':activeView.toUpperCase();
 $('page-title').innerHTML=activeView==='timeline'?'Make history <em>stick.</em>':activeView==='connections'?'See the <em>connections.</em>':'A little <em>revisiting.</em>';
 $('page-description').textContent=activeView==='timeline'?'A little context goes a long way. Collect the moments that matter and connect the dots between them.':activeView==='connections'?'Follow the threads between moments and see how one story leads to another.':'One year at a time, bring the stories you learned back to mind.';
 if(activeView==='review'){await enterReview();return}
 if(previous==='review'){
  reviewRequest++;reviewEpoch++;review=null;reviewBusy=false;
  try{if(selectedYear!==null)await loadYearPage(`?around=${selectedYear}`);else selectedYear=years[0]??null;renderTimeline();renderYearOptions();await Promise.all([loadEvents(),loadYearInfo()])}catch(error){showError(error);return}
 }
 if(activeView==='connections'&&selectedYear!==null)try{await showGraph(selectedYear,true)}catch(error){showError(error)}
});
$('previous-years').onclick=async()=>{try{if(await loadYearPage(`?before=${years[0]}`)){await selectYear(years[0]);$('timeline-status').textContent='Showing earlier years.'}}catch(e){showError(e)}};
$('next-years').onclick=async()=>{try{if(await loadYearPage(`?after=${years[years.length-1]}`)){await selectYear(years[0]);$('timeline-status').textContent='Showing later years.'}}catch(e){showError(e)}};
$('jump-form').onsubmit=async e=>{e.preventDefault();try{const target=Number($('jump-year').value);if(await loadYearPage(`?around=${target}`)){if(years.length){const closest=years.reduce((a,b)=>Math.abs(b-target)<Math.abs(a-target)?b:a);await selectYear(closest);$('timeline-status').textContent=closest===target?`Showing ${target}.`:`No saved year ${target}; showing nearby years.`}else{$('timeline-status').textContent='No years have been saved yet.'}}}catch(err){showError(err)}};
$('timeline').onclick=async e=>{let b=e.target.closest('[data-year]');if(b)try{await selectYear(Number(b.dataset.year));if(innerWidth<=900)$('detail-panel').scrollIntoView({behavior:'smooth'})}catch(err){showError(err)}};
$('edit-graph-connection').onclick=()=>{const link=graphLinks.get($('graph-connection').value);if(link)openLink(link)};
$('graph-year').onchange=async e=>{try{const year=Number(e.target.value);if(!await yearExists(year)){e.target.value=selectedYear??'';throw Error('Choose an existing year.')}await selectYear(year);await showGraph(selectedYear,true)}catch(err){showError(err)}};$('graph-expand').onclick=async()=>{try{await showGraph(selectedYear)}catch(err){showError(err)}};$('graph-fit').onclick=()=>graphInstance?.fit(undefined,40);
$('detail-content').onclick=async e=>{let open=e.target.closest('[data-open-event]'),edit=e.target.closest('[data-edit]'),del=e.target.closest('[data-delete]'),removeImage=e.target.closest('[data-remove-image]');if(open){openEventDetails(events.find(x=>x.id===open.dataset.openEvent));return}if(removeImage){const event=events.find(x=>x.id===removeImage.dataset.removeImage);if(confirm('Remove this image?'))try{await api(`/api/events/${event.id}/image?version=${event.version}`,{method:'DELETE'});await loadEvents()}catch(err){showError(err)}}if(edit)openEvent(events.find(x=>x.id===edit.dataset.edit));if(del){const event=events.find(x=>x.id===del.dataset.delete);if(confirm('Delete this event?'))try{await api(`/api/events/${event.id}?version=${event.version}`,{method:'DELETE'});await loadStats();await loadEvents()}catch(err){showError(err)}}};
$('year-form').onsubmit=async e=>{e.preventDefault();let year=Number($('new-year').value);try{await send('/api/years','POST',{year});await loadYearPage(`?around=${year}`);await loadStats();await selectYear(year);$('year-dialog').close()}catch(err){showError(err)}};
$('connection-form').onsubmit=async e=>{e.preventDefault();const from_year=Number($('connection-from').value),to_year=Number($('connection-to').value);if(from_year===to_year){alert('Choose two different years.');return}try{if(!await yearExists(from_year)||!await yearExists(to_year)){alert('Choose two existing years.');return}}catch(err){showError(err);return}const data={from_year,to_year,note:$('connection-note').value.trim()};if(editingLink)data.version=editingLink.version;try{await send(editingLink?`/api/connections/${editingLink.id}`:'/api/connections',editingLink?'PATCH':'POST',data);$('connection-dialog').close();await refreshGraph()}catch(err){showError(err)}};
$('delete-connection').onclick=async()=>{if(editingLink&&confirm('Delete this connection?'))try{await api(`/api/connections/${editingLink.id}?version=${editingLink.version}`,{method:'DELETE'});$('connection-dialog').close();await refreshGraph()}catch(err){showError(err)}};
$('quick-entry').addEventListener('change',()=>{let text=$('quick-entry').value.trim();const year=text.match(/\b\d{4}\b/);if(year){$('event-year').value=year[0];text=text.replace(year[0],' ')}const match=text.match(new RegExp('\\b('+months.join('|')+'|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\\b','i'));if(match){$('event-month').value=months.findIndex(m=>m.toLowerCase().startsWith(match[0].toLowerCase().slice(0,3)))+1;const before=text.slice(0,match.index),after=text.slice(match.index+match[0].length);const db=before.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s*$/i),da=after.match(/^\s*(\d{1,2})(?:st|nd|rd|th)?\b/i);if(db){$('event-day').value=db[1];text=before.slice(0,db.index)+' '+after}else if(da){$('event-day').value=da[1];text=before+' '+after.slice(da[0].length)}else text=before+' '+after}text=text.replace(/^[\s,.:;–—-]+|[\s,.:;–—-]+$/g,'').replace(/\s+/g,' ');if(text)$('event-title').value=text});
$('event-form').onsubmit=async e=>{e.preventDefault();const year=Number($('event-year').value),month=Number($('event-month').value)||null,day=Number($('event-day').value)||null,title=$('event-title').value.trim();if(!title){alert('Please enter a title.');return}if(day&&!month){alert('Choose a month for the day.');return}const data={year,month,day,title,notes:$('event-notes').value.trim()};if(editingEvent)data.version=editingEvent.version;const file=selectedImage;if(file&&file.size>10*1024*1024){alert('Image must be at most 10 MiB.');return}const button=$('event-form').querySelector('[type=submit]');button.disabled=true;try{const saved=await send(editingEvent?`/api/events/${editingEvent.id}`:'/api/events',editingEvent?'PATCH':'POST',data);$('event-dialog').close();await loadStats();if(activeView==='review'){await refreshReviewEvents()}else{if(!years.includes(year))await loadYearPage(`?around=${year}`);await selectYear(year)}if(file){const form=new FormData();form.append('image',file);try{await api(`/api/events/${saved.id}/image?version=${saved.version}`,{method:'POST',body:form});await loadEvents()}catch(err){alert(`Event saved, but the image could not be saved: ${err.message}`)}}}catch(err){showError(err)}finally{button.disabled=false}};
// The panel is below the timeline on small screens, where horizontal resizing is hidden.
const panelResizer=$('panel-resizer');
let requestedPanelWidth=350;
try{const saved=Number(localStorage.getItem('chronicle-panel-width'));if(Number.isFinite(saved)&&saved>=260&&saved<=650)requestedPanelWidth=saved}catch{}
function setPanelWidth(width,persist=false){
 const sidebarWidth=document.querySelector('.sidebar')?.getBoundingClientRect().width||220;
 const maxWidth=Math.max(260,Math.min(650,window.innerWidth-sidebarWidth-400));
 const bounded=Math.round(Math.max(260,Math.min(maxWidth,width)));
 document.documentElement.style.setProperty('--panel-width',`${bounded}px`);
 panelResizer.setAttribute('aria-valuemax',String(Math.round(maxWidth)));
 panelResizer.setAttribute('aria-valuenow',String(bounded));
 if(graphInstance&&activeView==='connections')graphInstance.resize();
 if(persist){requestedPanelWidth=bounded;try{localStorage.setItem('chronicle-panel-width',String(bounded))}catch{}}
 return bounded;
}
let panelDrag=null;
panelResizer.addEventListener('pointerdown',event=>{
 if(event.button!==0)return;
 panelDrag={id:event.pointerId,startX:event.clientX,startWidth:$('detail-panel').getBoundingClientRect().width};
 panelResizer.setPointerCapture(event.pointerId);document.body.classList.add('resizing-panel');event.preventDefault();
});
panelResizer.addEventListener('pointermove',event=>{if(panelDrag&&event.pointerId===panelDrag.id)setPanelWidth(panelDrag.startWidth+panelDrag.startX-event.clientX)});
function finishPanelResize(event){if(!panelDrag||event.pointerId!==panelDrag.id)return;panelDrag=null;document.body.classList.remove('resizing-panel');setPanelWidth($('detail-panel').getBoundingClientRect().width,true)}
panelResizer.addEventListener('pointerup',finishPanelResize);panelResizer.addEventListener('pointercancel',finishPanelResize);panelResizer.addEventListener('lostpointercapture',finishPanelResize);
panelResizer.addEventListener('keydown',event=>{
 const current=$('detail-panel').getBoundingClientRect().width;
 if(event.key==='ArrowLeft')setPanelWidth(current+20,true);else if(event.key==='ArrowRight')setPanelWidth(current-20,true);else if(event.key==='Home')setPanelWidth(260,true);else if(event.key==='End')setPanelWidth(650,true);else return;
 event.preventDefault();
});
window.addEventListener('resize',()=>{if(window.innerWidth>900)setPanelWidth(requestedPanelWidth);if(graphInstance&&activeView==='connections')graphInstance.resize()});
if(window.innerWidth>900)setPanelWidth(requestedPanelWidth);
async function start(){try{await loadYearPage();await loadStats();selectedYear=years[0]??null;renderTimeline();renderYearOptions();await Promise.all([loadEvents(),loadYearInfo()]);startSocket()}catch(err){document.body.innerHTML=`<main style="padding:3rem;font-family:sans-serif"><h1>Unable to connect to Chronicle</h1><p>${esc(err.message)}</p><p>Start PostgreSQL and the Rust server; see README.md.</p></main>`}}
start();

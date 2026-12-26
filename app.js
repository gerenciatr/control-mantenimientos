'use strict';
const TYPES=[['grease','Engrase',2000],['oil','Cambio de aceite',10000],['gear','Caja y transmisión',100000],['bearing','Rodamientos',48000]];
const KEY='transintercol-maintenance-v1';
let state={version:1,vehicles:[]};
let legacySource=null;try{const old=JSON.parse(localStorage.getItem(KEY));if(valid(old))legacySource=old}catch{}
let repo=null,activeUser=null,cloudReady=false,cloudBusy=false,refreshBusy=false,loadGeneration=0;
let selected=state.vehicles[0]?.plate,mode,service;
const $=id=>document.getElementById(id),fmt=n=>n.toLocaleString('es-CO'),today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/Bogota',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()),vehicle=()=>state.vehicles.find(v=>v.plate===selected);
async function save(next){
  if(cloudBusy||refreshBusy||!cloudReady||!activeUser){notify('Espera a que termine la conexión antes de guardar.');return false}
  const generation=loadGeneration,userId=activeUser.id,repository=repo;cloudBusy=true;setBusy(true);setSync('Guardando en línea…');
  try{const payload=await repository.commit(next);if(generation!==loadGeneration||activeUser?.id!==userId)return false;state=payload;setSync('Guardado en línea · '+syncTime());return true}
  catch(error){
    if(error.name==='CloudConflict'){
      try{state=await repo.load(activeUser.id);if(!state.vehicles.some(v=>v.plate===selected))selected=state.vehicles[0]?.plate;render();if($('dialog').open)$('dialog').close();notify('Otro equipo guardó cambios antes. Cargamos la versión reciente. Tu intento NO se guardó: revisa y vuelve a ingresarlo.');setSync('Datos recientes cargados · Revisa tu cambio pendiente.','warning')}
      catch(loadError){notify('No se pudo confirmar el guardado ni cargar los cambios recientes. Pulsa Actualizar datos antes de reintentar.');setSync(errorText(loadError),'error');cloudReady=false}
    }else{notify('No se pudo confirmar el guardado: '+errorText(error)+'. Pulsa Actualizar datos antes de reintentar.');setSync('Guardado no confirmado. Revisa la conexión.','error');cloudReady=false}
    return false;
  }finally{cloudBusy=false;setBusy(false);render()}
}
function intervalFor(v,key){return v.intervals?.[key]??TYPES.find(t=>t[0]===key)[2]}
function serviceTypes(v){return TYPES.map(([key,name])=>[key,name,intervalFor(v,key)])}
function calc(current,last,interval){if(last===undefined)return null;return {target:last+interval,remaining:last+interval-current,used:Math.max(0,Math.min(100,(current-last)/interval*100))}}
const resetButton=document.createElement('button');
resetButton.type='button';
resetButton.className='secondary';
resetButton.textContent='Reiniciar odómetro';
$('setup').after(resetButton);
resetButton.onclick=()=>open('reset');

const undoButton=document.createElement('button');
undoButton.id='undoLast';
undoButton.type='button';
undoButton.className='delete-button';
undoButton.textContent='Deshacer último registro';
const undoStatus=document.createElement('div');
undoStatus.setAttribute('role','status');
undoStatus.style.cssText='font-size:14px;margin:8px 0;color:#445569';
const undoBar=document.createElement('div');
undoBar.style.cssText='display:flex;align-items:center;flex-wrap:wrap;gap:8px 14px;margin:16px 0';
undoBar.append(undoButton,undoStatus);
$('history').closest('.scroll').before(undoBar);

function updateUndo(v){
  const e=v?.events.at(-1);
  const allowed=e&&(e.type==='Lectura diaria'||TYPES.some(t=>t[1]===e.type)||
    (e.type==='Reinicio de odómetro'&&e.previousLast));
  undoButton.disabled=!cloudReady||cloudBusy||!allowed;
  undoStatus.textContent=!e?'Sin registros para deshacer.':allowed?
    e.type+' · '+fmt(e.km)+' km · '+e.date:
    'El último registro es de '+e.type.toLowerCase()+'. No se pueden omitir registros.';
}

// Older services did not store their previous reference. Never infer it
// across a configuration change or an odometer reset.
function previousService(v,key,e){
  if(e.previousLastKm!==undefined)return e.previousLastKm;
  for(let i=v.events.length-2;i>=0;i--){
    const prior=v.events[i];
    if(prior.type===e.type)return prior.km;
    if(prior.type==='Configuración'||prior.type==='Intervalos')break;
    if(prior.type==='Reinicio de odómetro'){
      const left=prior.note?.split('Faltantes: ')[1]?.split(', ').find(s=>s.startsWith(e.type+': '));
      const value=left?.slice(e.type.length+2).match(/^(-?[\d.]+) km$/);
      if(value)return prior.km+Number(value[1].replaceAll('.',''))-intervalFor(v,key);
      break;
    }
  }
  const raw=prompt(v.plate+' · '+e.type+'\nEste registro antiguo no guardó la referencia anterior. Ingresa el kilometraje del servicio anterior sin puntos. Si no lo conoces, cancela.');
  if(raw===null)return null;
  return /^-?\d+$/.test(raw.trim())?Number(raw):NaN;
}

function revertLast(v){
  const e=v.events.at(-1);
  if(!e)return;
  let detail;
  if(e.type==='Lectura diaria'){
    const delta=e.note?.match(/^([\d.]+) km desde la lectura anterior$/);
    const km=e.previousKm??(delta?e.km-Number(delta[1].replaceAll('.','')):NaN);
    if(v.km!==e.km||!Number.isSafeInteger(km)||km<0||km>e.km)throw Error('No se pudo verificar la lectura anterior.');
    v.km=km;
    detail='El odómetro volverá a '+fmt(km)+' km.';
  }else if(e.type==='Reinicio de odómetro'&&e.previousLast){
    v.km=e.previousKm;
    v.last=e.previousLast;
    detail='Se restaurarán el odómetro de '+fmt(v.km)+' km y las referencias anteriores al reinicio.';
  }else{
    const key=TYPES.find(t=>t[1]===e.type)?.[0];
    if(!key||v.last[key]!==e.km)return;
    const km=previousService(v,key,e);
    if(km===null)return;
    if(!Number.isSafeInteger(km)||km>e.km||km< -1e12)throw Error('Revisa el kilometraje anterior del servicio.');
    v.last[key]=km;
    detail=e.type+' volverá a la referencia de '+fmt(km)+' km. El odómetro seguirá en '+fmt(v.km)+' km.';
  }
  v.events.pop();
  if(!valid({version:1,vehicles:[v]}))throw Error('El estado anterior no coincide con el historial.');
  return detail;
}

undoButton.onclick=async()=>{
  if(cloudBusy||!cloudReady||undoButton.disabled)return;
  if(refreshBusy){undoStatus.textContent='Actualizando datos. Intenta de nuevo en unos segundos.';return}
  const next=structuredClone(state),v=next.vehicles.find(x=>x.plate===selected);
  const e=v.events.at(-1);
  let detail;
  try{detail=revertLast(v)}catch(err){undoStatus.textContent=err.message;return}
  if(!detail||!confirm('¿Borrar el último registro de '+v.plate+' en la cuenta compartida?\n\n'+e.date+' · '+e.type+' · '+fmt(e.km)+' km\n'+detail+'\nSe recalcularán los mantenimientos.'))return;
  if(await save(next)){
    notify(v.plate+' · Registro eliminado. '+detail.replace('volverá','volvió').replace('seguirá','sigue').replace('Se restaurarán','Se restauraron'));
    undoStatus.textContent='Registro eliminado. '+undoStatus.textContent;
  }else undoStatus.textContent=$('feedback').textContent;
};

function resetFields(v){
  $('modaltitle').textContent='Reiniciar odómetro · '+v.plate;
  $('fields').innerHTML='<p>Lectura anterior: '+fmt(v.km)+' km. El historial se conserva. El reinicio no registra servicios.</p>'+
    '<label for="newKm">Nueva lectura del tablero (km)</label><input id="newKm" name="km" type="number" required min="0" max="'+(v.km-1)+'" step="1">'+
    '<p>Revisa los kilómetros faltantes. Usa 0 para un servicio pendiente y un valor negativo si está atrasado.</p>'+
    serviceTypes(v).map(([k,name,interval])=>{
      const c=calc(v.km,v.last[k],interval);
      return '<label for="left_'+k+'">'+name+' · km faltantes</label><input id="left_'+k+'" type="number" name="'+k+'" step="1" max="'+interval+'" '+(c?'required value="'+c.remaining+'"':'placeholder="Sin configurar"')+'>';
    }).join('');
}
function applyReset(v,f){
  const km=Number(f.get('km')), previousKm=v.km, last={}, review=[];
  if(!f.get('km')||!Number.isSafeInteger(km)||km<0||km>=previousKm)throw Error('Ingresa una lectura menor a la actual.');
  for(const [k,name,interval] of serviceTypes(v)){
    const raw=f.get(k);
    if(raw==='' && v.last[k]===undefined)continue;
    const remaining=Number(raw),ref=km+remaining-interval;
    if(!raw||!Number.isSafeInteger(remaining)||remaining>interval||ref< -1e12)throw Error('Revisa los kilómetros faltantes de '+name+'.');
    last[k]=ref;
    review.push(name+': '+fmt(remaining)+' km');
  }
  const note=fmt(previousKm)+' → '+fmt(km)+' km. Faltantes: '+(review.join(', ')||'sin configurar');
  if(!confirm('¿Confirmas el reinicio de '+v.plate+'?\n'+note))return false;
  v.events.push({date:today(),type:'Reinicio de odómetro',km,previousKm,previousLast:{...v.last},note});
  v.km=km;
  v.last=last;
  return true;
}
function validHistory(v,num,date){
  if(!Array.isArray(v.events))return false;
  let limit=v.km;
  for(let i=v.events.length-1;i>=0;i--){
    const e=v.events[i];
    if(!e||!date(e.date)||!num(e.km)||e.km>limit||typeof e.type!=='string'||e.type.length>100||(e.note&&typeof e.note!=='string'))return false;
    if(e.type==='Reinicio de odómetro'){
      if(!num(e.previousKm)||e.previousKm<=e.km)return false;
      limit=e.previousKm;
    }
  }
  return true;
}
function render(){updateUndo(vehicle());resetButton.disabled=!vehicle()?.km||!cloudReady;updateMigration();renderSummary();const v=vehicle();for(const el of $('daily').elements)el.disabled=!v||!cloudReady;$('setup').disabled=!v||!cloudReady;$('intervals').disabled=!v||!cloudReady;$('deleteVehicle').disabled=!v||!cloudReady;$('add').disabled=!cloudReady;if(!v){$('plate').textContent='Sin vehículos';$('km').textContent='—';$('fleet').replaceChildren();$('cards').innerHTML='<div class="panel">Agrega un vehículo o importa tu respaldo para comenzar.</div>';$('history').replaceChildren();return}$('plate').textContent=v.plate;$('km').textContent=fmt(v.km);$('fleet').innerHTML=state.vehicles.map(x=>{const status=vehicleStatus(x);return `<button class="${x.plate===selected?'active':''}" data-plate="${x.plate}">${x.plate}<small class="fleet-state ${status}">${status}</small></button>`}).join('');$('cards').innerHTML=serviceTypes(v).map(([key,name,interval])=>{const c=calc(v.km,v.last[key],interval),status=!c?'Sin configurar':c.remaining<0?'Excedido':c.remaining<=700?'Próximo':'Normal';return `<article class="card ${c&&c.remaining<0?'due':c&&c.remaining<=700?'soon':''}"><span class="badge">${status}</span><h3>${name}</h3><p>Cada ${fmt(interval)} km</p><strong>${!c?'Por configurar':c.remaining<0?fmt(-c.remaining)+' km de atraso':c.remaining===0?'Servicio pendiente':fmt(c.remaining)+' km'}</strong><p>${!c?'Indica el km del último servicio.':c.remaining>0?'para el próximo mantenimiento':'Requiere mantenimiento'}</p><div class="track"><div style="width:${c?c.used:0}%"></div></div><p>${c?`${v.last[key]<0?'Servicio anterior al reinicio':'Último: '+fmt(v.last[key])+' km'} · Próximo: ${fmt(c.target)} km`:'Sin fecha de vencimiento hasta configurar'}</p><button class="secondary" data-service="${key}">${c?'Registrar servicio':'Configurar'}</button></article>`}).join('');$('history').replaceChildren();if(!v.events.length){$('history').innerHTML='<tr><td colspan="4">Aún no hay registros de actividad para este vehículo.</td></tr>'}else for(const e of [...v.events].reverse()){const tr=document.createElement('tr');for(const value of [e.date,e.type,fmt(e.km)+' km',e.note||'—']){const td=document.createElement('td');td.textContent=value;tr.append(td)}$('history').append(tr)}}
$('date').value=today();$('date').max=today();
$('fleet').onclick=e=>{const b=e.target.closest('[data-plate]');if(b){selected=b.dataset.plate;$('feedback').textContent='';render()}};
$('daily').onsubmit=async e=>{e.preventDefault();if(cloudBusy||!cloudReady)return;const v=vehicle(),km=Number($('reading').value),date=$('date').value,lastDate=v.events.reduce((a,e)=>e.date>a?e.date:a,'');if(!Number.isSafeInteger(km)||km<v.km){$('feedback').textContent='El odómetro debe ser un entero igual o mayor a la lectura actual.';return}if(date>today()||date<lastDate){$('feedback').textContent='La fecha debe ser igual o posterior al último registro y no estar en el futuro.';return}const next=structuredClone(state),nv=next.vehicles.find(x=>x.plate===selected);nv.events.push({date,type:'Lectura diaria',km,previousKm:v.km,note:fmt(km-v.km)+' km desde la lectura anterior'});nv.km=km;if(await save(next)){$('reading').value='';$('feedback').textContent='Lectura guardada. Mantenimientos actualizados.';render()}};
function open(m,key){if(cloudBusy||refreshBusy||!cloudReady)return;mode=m;service=key;$('defaultIntervals').hidden=m!=='intervals';$('modalerror').textContent='';const v=vehicle();if(m==='reset'){resetFields(v)}else if(m==='add'){$('modaltitle').textContent='Agregar vehículo';$('fields').innerHTML='<label>Placa</label><input name="plate" maxlength="12" pattern="[A-Za-z0-9-]+" required><label>Odómetro actual (km)</label><input name="km" type="number" min="0" step="1" required>'}else if(m==='intervals'){$('modaltitle').textContent='Intervalos · '+v.plate;$('fields').innerHTML='<p>Cada cuántos kilómetros se realiza cada mantenimiento de este vehículo. Se recalculará desde el último servicio registrado; cambiar estos valores no registra un mantenimiento nuevo.</p>'+serviceTypes(v).map(([key,name,interval])=>`<label for="interval_${key}">${name}: cada (km)</label><input id="interval_${key}" name="${key}" type="number" min="1" max="1000000000" step="1" required value="${interval}">`).join('')}else if(m==='setup'){$('modaltitle').textContent='Últimos mantenimientos';$('fields').innerHTML='<p>Escribe la lectura del odómetro en la que se hizo cada servicio. Deja vacío lo que no conozcas. Después de un reinicio se admiten referencias negativas para servicios del tablero anterior.</p>'+TYPES.map(([k,n])=>`<label>${n} (km)</label><input name="${k}" type="number" min="-1000000000000" max="${v.km}" step="1" value="${v.last[k]??''}">`).join('')}else{const t=TYPES.find(t=>t[0]===key);$('modaltitle').textContent='Registrar '+t[1].toLowerCase();$('fields').innerHTML=`<p>El siguiente servicio se calculará a ${fmt(intervalFor(v,key))} km desde esta lectura.</p><label>Fecha del servicio</label><input name="date" type="date" max="${today()}" value="${today()}" required><label>Odómetro al realizarlo (km)</label><input name="km" type="number" min="${Math.max(0,v.last[key]??0)}" max="${v.km}" step="1" value="${v.km}" required><label>Observación (opcional)</label><input name="note" maxlength="250" placeholder="Taller, factura u observaciones">`}$('dialog').showModal()}
$('add').onclick=()=>open('add');$('intervals').onclick=()=>open('intervals');$('defaultIntervals').onclick=()=>{for(const [key,,interval]of TYPES)$('interval_'+key).value=interval};$('setup').onclick=()=>open('setup');$('cards').onclick=e=>{const b=e.target.closest('[data-service]');if(b)open(vehicle().last[b.dataset.service]===undefined?'setup':'service',b.dataset.service)};$('cancel').onclick=()=>$('dialog').close();
$('modalform').onsubmit=async e=>{e.preventDefault();if(cloudBusy||!cloudReady)return;const f=new FormData(e.target),next=structuredClone(state),v=next.vehicles.find(x=>x.plate===selected);if(mode==='add'){const plate=String(f.get('plate')).trim().toUpperCase(),km=Number(f.get('km'));if(!/^[A-Z0-9-]{1,12}$/.test(plate)||next.vehicles.some(x=>x.plate===plate)||!Number.isSafeInteger(km)||km<0){$('modalerror').textContent='Revisa la placa (no debe estar repetida) y el kilometraje.';return}next.vehicles.push({plate,km,last:{},events:[]});if(await save(next)){selected=plate;$('dialog').close();render()}return}if(mode==='reset'){try{if(!applyReset(v,f))return}catch(err){$('modalerror').textContent=err.message;return}}else if(mode==='intervals'){try{const changed=applyIntervals(v,f,today());if(!changed){$('dialog').close();notify('Los intervalos ya tenían esos valores.');return}}catch(error){$('modalerror').textContent=error.message;return}}else if(mode==='setup'){for(const [k]of TYPES){const raw=f.get(k);if(raw===''){delete v.last[k];continue}const n=Number(raw);if(!Number.isSafeInteger(n)||n< -1e12||n>v.km){$('modalerror').textContent='Revisa la referencia. No puede superar el odómetro actual.';return}v.last[k]=n}v.events.push({date:today(),km:v.km,type:'Configuración',note:'Actualización de referencias de mantenimiento'})}else{const km=Number(f.get('km')),date=f.get('date');if(!Number.isSafeInteger(km)||km<0||km>v.km||km<(v.last[service]??0)||!date||date>today()){$('modalerror').textContent='Revisa la fecha y el kilometraje del servicio.';return}const previousLastKm=v.last[service];v.last[service]=km;v.events.push({date,km,previousLastKm,type:TYPES.find(t=>t[0]===service)[1],note:String(f.get('note')||'')})}if(await save(next)){if(mode==='reset'){$('reading').value='';$('feedback').textContent='Reinicio guardado. Verifica los próximos servicios.'}$('dialog').close();render()}};
$('export').onclick=()=>{const url=URL.createObjectURL(new Blob([JSON.stringify(state,null,2)],{type:'application/json'})),a=document.createElement('a');a.href=url;a.download='respaldo-mantenimientos-'+today()+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)};
$('import').onclick=()=>$('file').click();
function applyIntervals(v,form,date){
  const intervals={},changes=[];
  for(const [key,name]of TYPES){const raw=form.get(key),n=Number(raw);if(raw===null||String(raw).trim()===''||!Number.isSafeInteger(n)||n<1||n>1000000000)throw new Error('Cada intervalo debe ser un número entero de kilómetros entre 1 y 1.000.000.000.');intervals[key]=n;const before=intervalFor(v,key);if(before!==n)changes.push(name+': '+fmt(before)+' → '+fmt(n)+' km')}
  if(!changes.length)return false;
  v.intervals=intervals;v.events.push({date,km:v.km,type:'Intervalos',note:changes.join(' · ')});return true;
}
function valid(s){
  const num=n=>Number.isSafeInteger(n)&&n>=0&&n<=1000000000000;
  const date=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&!Number.isNaN(Date.parse(x+'T12:00:00Z'));
  return !!(s&&s.version===1&&Array.isArray(s.vehicles)&&s.vehicles.length<1000
    &&s.vehicles.every(v=>v&&typeof v.plate==='string'&&/^[A-Z0-9-]{1,12}$/.test(v.plate)&&num(v.km)
      &&v.last&&typeof v.last==='object'&&!Array.isArray(v.last)
      &&(v.intervals===undefined||(v.intervals&&typeof v.intervals==='object'&&!Array.isArray(v.intervals)&&Object.entries(v.intervals).every(([k,n])=>TYPES.some(t=>t[0]===k)&&Number.isSafeInteger(n)&&n>=1&&n<=1000000000)))
      &&Object.entries(v.last).every(([k,n])=>TYPES.some(t=>t[0]===k)&&num(Math.abs(n))&&n<=v.km)
      &&validHistory(v,num,date))
    &&new Set(s.vehicles.map(v=>v.plate)).size===s.vehicles.length);
}
$('file').onchange=async e=>{if(cloudBusy||!cloudReady)return;try{const f=e.target.files[0];if(!f)return;if(f.size>10000000)throw Error();const s=JSON.parse(await f.text());if(!valid(s))throw Error();if(!confirm('Esto reemplazará los registros EN LÍNEA de la cuenta compartida para ambos equipos. Descarga primero un respaldo. ¿Importar este archivo?'))return;if(await save(s)){selected=s.vehicles[0]?.plate;render();$('feedback').textContent='Respaldo restaurado.'}}catch{$('feedback').textContent='El archivo no es un respaldo válido.'}e.target.value=''};
// Logo compartido del repositorio; sin carga o personalización desde la página.
function renderLogo(){const img=$('companyLogo');img.onload=()=>{img.hidden=false;$('logoPlaceholder').hidden=true};img.onerror=()=>{img.hidden=true;$('logoPlaceholder').hidden=false};img.src='logo-transintercol.png'}
renderLogo();

function serviceState(c){return !c?'pendientes':c.remaining<0?'excedido':c.remaining<=700?'próximo':'normal'}
function vehicleStatus(v){const states=serviceTypes(v).map(([k,,i])=>serviceState(calc(v.km,v.last[k],i)));return states.includes('excedido')?'excedido':states.includes('pendientes')?'pendientes':states.includes('próximo')?'próximo':'normal'}
function readingDate(v){const dates=v.events.filter(e=>e.type==='Lectura diaria'||e.type==='Reinicio de odómetro').map(e=>e.date).sort();return dates.at(-1)||'Excel / inicial'}
function reportCells(v){return [v.plate,fmt(v.km)+' km',readingDate(v),...serviceTypes(v).map(([k,,i])=>{const c=calc(v.km,v.last[k],i);return !c?'Sin configurar':c.remaining<0?fmt(-c.remaining)+' km de atraso':fmt(c.remaining)+' km'}),vehicleStatus(v)]}
function renderSummary(){if(!$('reportRows'))return;const totals={normal:0,'próximo':0,excedido:0,pendientes:0};$('reportRows').replaceChildren();for(const v of state.vehicles){const status=vehicleStatus(v);totals[status]++;const row=document.createElement('tr');reportCells(v).forEach((value,i)=>{const td=document.createElement('td');td.textContent=value;if(i>=3&&i<=6){const [key,,interval]=serviceTypes(v)[i-3];td.className='report-status '+serviceState(calc(v.km,v.last[key],interval));const detail=document.createElement('small');detail.className='report-interval';detail.textContent='Cada '+fmt(interval)+' km';td.append(detail)}if(i===7)td.className='report-status '+status;row.append(td)});$('reportRows').append(row)}$('reportDate').textContent='Generado: '+new Intl.DateTimeFormat('es-CO',{timeZone:'America/Bogota',dateStyle:'long',timeStyle:'short'}).format(new Date());$('reportTotals').textContent=state.vehicles.length+' vehículos  ·  '+totals.excedido+' excedidos  ·  '+totals['próximo']+' próximos  ·  '+totals.normal+' normales  ·  '+totals.pendientes+' pendientes';}
$('deleteVehicle').onclick=async()=>{if(cloudBusy||!cloudReady)return;const v=vehicle();if(!v)return;if(!confirm('¿Eliminar '+v.plate+' y todo su historial de la cuenta compartida (en ambos equipos)? Descarga un respaldo antes si deseas conservarlos.'))return;const next=structuredClone(state);next.vehicles=next.vehicles.filter(x=>x.plate!==v.plate);if(await save(next)){selected=next.vehicles[0]?.plate;render();$('feedback').textContent='Vehículo eliminado.'}};
$('showReport').onclick=()=>{renderSummary();$('reportView').hidden=false;document.body.classList.add('report-open');$('closeReport').focus()};
function closeReport(){$('reportView').hidden=true;document.body.classList.remove('report-open');$('showReport').focus()}
$('closeReport').onclick=closeReport;document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!$('reportView').hidden)closeReport()});
$('downloadReport').onclick=async()=>{try{const W=1440,H=325+state.vehicles.length*56,scale=2;if(H>15000)throw Error('Hay demasiados vehículos para una sola imagen.');const canvas=document.createElement('canvas');canvas.width=W*scale;canvas.height=H*scale;const ctx=canvas.getContext('2d');ctx.scale(scale,scale);ctx.fillStyle='#ffffff';ctx.fillRect(0,0,W,H);ctx.fillStyle='#122841';ctx.fillRect(0,0,W,116);ctx.fillStyle='#d7f279';ctx.font='bold 12px Arial';ctx.fillText('TRANSINTERCOL · DIRECCIÓN DE OPERACIONES',40,32);ctx.fillStyle='white';ctx.font='bold 27px Arial';ctx.fillText('Consolidado de mantenimientos',40,69);ctx.font='13px Arial';ctx.fillText($('reportDate').textContent,40,95);const logo=$('companyLogo');if(logo.complete&&logo.naturalWidth){const f=Math.min(185/logo.naturalWidth,72/logo.naturalHeight);ctx.drawImage(logo,W-225,20,logo.naturalWidth*f,logo.naturalHeight*f)}ctx.fillStyle='#40586c';ctx.font='bold 15px Arial';ctx.fillText($('reportTotals').textContent,40,153);const widths=[120,140,130,180,180,210,190,170],headers=['Placa','Odómetro','Última lectura','Engrase','Aceite','Caja y transmisión','Rodamientos','Estado'];ctx.fillStyle='#eaf0f5';ctx.fillRect(40,176,1320,40);ctx.font='bold 12px Arial';ctx.fillStyle='#3c5368';let x=40;headers.forEach((t,i)=>{ctx.fillText(t,x+10,201);x+=widths[i]});const colors={normal:'#24714e','próximo':'#a5640c',excedido:'#b83c32',pendientes:'#7b8693'};state.vehicles.forEach((v,r)=>{const y=216+r*56;ctx.fillStyle=r%2?'#f6f8fb':'#ffffff';ctx.fillRect(40,y,1320,56);let x=40;reportCells(v).forEach((t,i)=>{let status=i===7?vehicleStatus(v):null;if(i>=3&&i<=6){const [k,,interval]=serviceTypes(v)[i-3];status=serviceState(calc(v.km,v.last[k],interval))}ctx.fillStyle=colors[status]||'#273e53';ctx.font=(i===0||i===7?'bold ':'')+'13px Arial';ctx.fillText(t,x+10,y+(i>=3&&i<=6?23:33),widths[i]-18);if(i>=3&&i<=6){const [key]=TYPES[i-3];ctx.font='11px Arial';ctx.fillText('Cada '+fmt(intervalFor(v,key))+' km',x+10,y+43,widths[i]-18)}x+=widths[i]})});const bottom=235+state.vehicles.length*56;ctx.font='12px Arial';ctx.fillStyle='#526b7e';ctx.fillText('Kilómetros faltantes por servicio; cada celda indica el intervalo de ese vehículo. Rojo: excedido · Naranja: 0 a 700 km · Verde: más de 700 km · Gris: sin configurar.',40,bottom+14);ctx.font='11px Arial';ctx.fillText('Prioridad del estado: excedido > pendientes de configurar > próximo > normal. Lecturas según los registros de la cuenta compartida.',40,bottom+37);ctx.fillText('Excel / inicial: sin lectura diaria registrada. Actualiza los odómetros antes de enviar el reporte.',40,bottom+58);const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));if(!blob)throw Error('No se pudo generar la imagen.');const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='Consolidado_Transintercol_'+today()+'.png';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);$('reportFeedback').textContent='Imagen descargada. Lista para compartir.'}catch(e){$('reportFeedback').textContent='No se pudo descargar: '+e.message}};

// Acceso y sincronización de la cuenta compartida.
let disabledControls=[];
function syncTime(){return new Intl.DateTimeFormat('es-CO',{timeZone:'America/Bogota',timeStyle:'short'}).format(new Date())}
function setSync(text,kind='ok'){$('syncStatus').textContent=text;$('syncStatus').dataset.kind=kind}
function notify(text){$('feedback').textContent=text;if($('dialog').open)$('modalerror').textContent=text}
function errorText(error){const code=error?.code||'',message=String(error?.message||'No se pudo conectar');if(['PGRST205','42P01'].includes(code))return 'Primero ejecuta 01_crear_tabla.sql en SQL Editor de Supabase';if(code==='42501')return 'Revisa los permisos: vuelve a ejecutar el archivo SQL completo';if(/invalid login credentials/i.test(message))return 'Correo o contraseña incorrectos';if(/email not confirmed/i.test(message))return 'Confirma el correo del usuario en Authentication de Supabase';if(/fetch|network|failed to fetch/i.test(message))return 'No hay conexión con Supabase. Revisa tu conexión a internet';return message}
function setBusy(busy){if(busy){disabledControls=[...document.querySelectorAll('button,input,select')].map(el=>[el,el.disabled]);for(const [el]of disabledControls)el.disabled=true}else{for(const [el,disabled]of disabledControls)el.disabled=disabled;disabledControls=[]}}
function isEditing(){return $('dialog').open||$('reading').value!==''}
function updateMigration(){$('migrationPanel').hidden=!legacySource||!legacySource.vehicles.length||state.vehicles.length>0}
function downloadJSON(payload,name){const url=URL.createObjectURL(new Blob([JSON.stringify(payload,null,2)],{type:'application/json'})),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)}
async function connectSession(session){
  if(!session){loadGeneration++;activeUser=null;cloudReady=false;refreshBusy=false;state={version:1,vehicles:[]};selected=undefined;repo?.clear();repo=null;document.body.classList.remove('signed-in','report-open');$('reportView').hidden=true;if($('dialog').open)$('dialog').close();$('reading').value='';$('loginPassword').value='';$('loginFeedback').textContent='Inicia sesión para consultar los datos compartidos.';$('retryCloud').hidden=true;render();return}
  if(activeUser?.id===session.user.id&&(cloudReady||refreshBusy||cloudBusy))return;
  const generation=++loadGeneration;activeUser=session.user;cloudReady=false;refreshBusy=true;
  const repository=new CloudRepository(window.transintercolSupabase,valid);repo=repository;
  $('loginFeedback').textContent='Cargando datos compartidos…';$('retryCloud').hidden=true;$('loginButton').disabled=true;
  try{const payload=await repository.load(session.user.id);if(generation!==loadGeneration)return;state=payload;selected=state.vehicles[0]?.plate;cloudReady=true;document.body.classList.add('signed-in');$('loginPassword').value='';$('loginFeedback').textContent='';setSync('Cuenta compartida · Actualizado '+syncTime());render();updateMigration()}
  catch(error){if(generation!==loadGeneration)return;$('loginFeedback').textContent=errorText(error);$('retryCloud').hidden=false;setSync(errorText(error),'error')}
  finally{if(generation===loadGeneration){refreshBusy=false;$('loginButton').disabled=false}}
}
async function pullCloud(manual=false){
  if(!activeUser||!repo||cloudBusy||refreshBusy)return;
  if(isEditing()){
    if(!manual)return;
    if(!confirm('Hay un formulario en edición. ¿Descartar lo que no has guardado y cargar los datos recientes?'))return;
    $('reading').value='';if($('dialog').open)$('dialog').close();
  }
  const generation=loadGeneration,userId=activeUser.id,repository=repo,previousRevision=repo.revision;
  refreshBusy=true;if(manual)setBusy(true);setSync('Consultando datos compartidos…');
  try{const payload=await repository.load(userId);if(generation!==loadGeneration)return;if(!manual&&isEditing()){repository.revision=previousRevision;setSync('Formulario en edición · Se comprobarán los cambios al guardar.','warning');return}
    if(previousRevision!==repository.revision||!cloudReady||manual){state=payload;if(!state.vehicles.some(v=>v.plate===selected))selected=state.vehicles[0]?.plate;cloudReady=true;render();updateMigration()}
    setSync('Cuenta compartida · Actualizado '+syncTime());
  }catch(error){if(generation===loadGeneration)setSync('No se pudo actualizar: '+errorText(error),'error')}
  finally{if(generation===loadGeneration){refreshBusy=false;if(manual){setBusy(false);render()}}}
}
$('refreshCloud').onclick=()=>pullCloud(true);
$('logout').onclick=async()=>{if(cloudBusy||refreshBusy)return;const {error}=await window.transintercolSupabase.auth.signOut({scope:'local'});if(error){notify(errorText(error));return}await connectSession(null)};
$('downloadLocal').onclick=()=>{if(legacySource)downloadJSON(legacySource,'Respaldo_anterior_Transintercol_'+today()+'.json')};
$('migrateLocal').onclick=async()=>{if(!legacySource||cloudBusy||!cloudReady)return;if(state.vehicles.length){notify('Ya existen datos compartidos. Usa Importar respaldo solo si deseas reemplazarlos.');return}if(!confirm('¿Importar los '+legacySource.vehicles.length+' vehículos de este navegador a la cuenta compartida?'))return;const next=structuredClone(legacySource);delete next.logo;if(await save(next)){selected=state.vehicles[0]?.plate;render();updateMigration();notify('Datos importados en línea. Ya puedes abrir la misma cuenta en el otro computador.')}};
$('loginForm').onsubmit=async e=>{e.preventDefault();if(!window.transintercolSupabase)return;$('loginButton').disabled=true;$('loginFeedback').textContent='Iniciando sesión…';try{const {data,error}=await window.transintercolSupabase.auth.signInWithPassword({email:$('loginEmail').value.trim(),password:$('loginPassword').value});if(error)throw error;await connectSession(data.session)}catch(error){$('loginFeedback').textContent=errorText(error)}finally{$('loginButton').disabled=false}};
$('retryCloud').onclick=async()=>{const {data,error}=await window.transintercolSupabase.auth.getSession();if(error){$('loginFeedback').textContent=errorText(error);return}await connectSession(data.session)};
async function initCloud(){
  render();
  if(!window.supabase?.createClient||!window.TRANSINTERCOL_CONFIG){$('loginFeedback').textContent='No se pudo cargar la conexión. Revisa internet, config.js y cloud.js; después recarga la página.';$('loginButton').disabled=true;return}
  const config=window.TRANSINTERCOL_CONFIG;
  window.transintercolSupabase=window.supabase.createClient(config.supabaseUrl,config.supabasePublishableKey,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:false},global:{fetch:(input,options)=>fetch(input,{...options,signal:AbortSignal.timeout(20000)})}});
  // El callback no espera llamadas a Supabase, para evitar bloquear el cliente de Auth.
  window.transintercolSupabase.auth.onAuthStateChange((_event,session)=>{setTimeout(()=>connectSession(session),0)});
  try{const {data,error}=await window.transintercolSupabase.auth.getSession();if(error)throw error;await connectSession(data.session)}catch(error){$('loginFeedback').textContent=errorText(error)}
  setInterval(()=>{if(document.visibilityState==='visible'&&cloudReady)pullCloud()},15000);
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&cloudReady)pullCloud()});
}
initCloud();

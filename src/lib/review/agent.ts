// The review agent: injected at the top of every proxied page. It runs inside a sandboxed,
// opaque-origin iframe and talks to the review canvas only through postMessage. It reports the
// element under the pointer, captures anchors, draws pins (so they scroll with the page), blocks
// form submissions and reports navigation. All comment UI lives in the parent app.
//
// Embed mode runs the same agent on the live site (loaded by the embed script), next to a panel
// iframe served by the app: no proxy, so no URL rewriting, and forms work as usual.
//
// Kept as plain ES2017 in a string so the proxy can inline it without a build step.

export interface AgentConfig {
	/** `/_r/<token>/<host>`: the proxy path of the page's host (empty in embed mode). */
	base: string;
	host: string;
	/** Every host the project may show (www and apex count as one). */
	hosts?: string[];
	/** The site's protocol (https: except for local development). */
	protocol?: string;
	/** Embed mode: the app's origin, which serves the panel and the screenshot library. */
	app?: string;
}

/**
 * The agent as a function expression taking `peer`, a function returning the window it talks to
 * (the canvas's frame parent, or the embed panel).
 */
export function agentCode(config: AgentConfig): string {
	return `function(PEER){
var CFG=${JSON.stringify(config).replace(/</g, '\\u003c')};var EMBED=!!CFG.app;
/* Opaque origins have no storage or cookies: in-memory stand-ins keep site scripts running. */
function mem(){var d=Object.create(null);return{getItem:function(k){return k in d?d[k]:null},setItem:function(k,v){d[k]=String(v)},removeItem:function(k){delete d[k]},clear:function(){d=Object.create(null)},key:function(i){return Object.keys(d)[i]||null},get length(){return Object.keys(d).length}}}
function patch(n){try{window[n].length}catch(e){Object.defineProperty(window,n,{value:mem(),configurable:true})}}
patch('localStorage');patch('sessionStorage');
try{document.cookie}catch(e){var jar='';Object.defineProperty(Document.prototype,'cookie',{get:function(){return jar},set:function(v){var kv=String(v).split(';')[0];jar=jar?jar+'; '+kv:kv},configurable:true})}

var mode='browse',pins=[],layer=null,box=null,focusId=null;
function send(m){m.source='hitchflow-agent';try{PEER().postMessage(m,EMBED?CFG.app:'*')}catch(e){}}
var PREFIX=CFG.base.slice(0,CFG.base.length-CFG.host.length),HOSTS=CFG.hosts&&CFG.hosts.length?CFG.hosts:[CFG.host];
function realPath(){var p=location.pathname;if(EMBED||p.indexOf(PREFIX)!==0)return p;var rest=p.slice(PREFIX.length),i=rest.indexOf('/');return i<0?'/':rest.slice(i)}
function bare(h){return String(h).toLowerCase().replace(/^www\\./,'')}
function ours(h){h=bare(h);for(var i=0;i<HOSTS.length;i++)if(bare(HOSTS[i])===h)return true;return false}
/* Where the page "really" is, so relative and root-relative URLs resolve against the site. */
function virt(){return(CFG.protocol||'https:')+'//'+CFG.host+realPath()+location.search+location.hash}
/* A URL the site's scripts use, mapped into the proxy when it points at one of the project's hosts. */
function mapUrl(u){if(EMBED||u==null)return u;var s=String(u);if(!s||s.charAt(0)==='#'||/^(data|blob|javascript|mailto|tel|about):/i.test(s))return u;
  if(s.indexOf(PREFIX)===0||s.indexOf(location.origin+PREFIX)===0)return u;
  var t;try{t=new URL(s,virt())}catch(e){return u}
  if((t.protocol!=='http:'&&t.protocol!=='https:')||!ours(t.host))return u;
  return PREFIX+t.host+t.pathname+t.search+t.hash}
/* Keep script-driven requests and navigation inside the proxy. */
(function(){
  if(!EMBED){var of=window.fetch;if(of)window.fetch=function(input,init){try{if(typeof input==='string'||(window.URL&&input instanceof URL))input=mapUrl(String(input));else if(input&&input.url){var m=mapUrl(input.url);if(m!==input.url)input=new Request(m,input)}}catch(e){}return of.call(this,input,init)};
  if(window.XMLHttpRequest){var oo=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(){if(arguments.length>1)arguments[1]=mapUrl(arguments[1]);return oo.apply(this,arguments)}}}
  ['pushState','replaceState'].forEach(function(n){var o=history[n];if(!o)return;history[n]=function(st,ti,u){var r=o.call(history,st,ti,u==null?u:mapUrl(u));setTimeout(function(){if(document.body)hello()},0);return r}});
  addEventListener('popstate',function(){setTimeout(function(){if(document.body)hello()},0)});
})();
function bp(w){return w>=1920?'1920':w>=1440?'1440':w>=1280?'1280':w>=992?'desktop':w>=768?'tablet':w>=480?'mobile-landscape':'mobile-portrait'}
function esc(v){return window.CSS&&CSS.escape?CSS.escape(v):String(v).replace(/["\\\\]/g,'\\\\$&')}
function unique(sel){try{return document.querySelectorAll(sel).length===1}catch(e){return false}}
function selectorFor(el){
  var parts=[],node=el;
  while(node&&node.nodeType===1&&node!==document.body&&node!==document.documentElement&&parts.length<10){
    var wid=node.getAttribute('data-w-id');
    if(wid&&unique('[data-w-id="'+esc(wid)+'"]')){parts.unshift('[data-w-id="'+esc(wid)+'"]');return parts.join(' > ')}
    if(node.id&&unique('#'+esc(node.id))){parts.unshift('#'+esc(node.id));return parts.join(' > ')}
    var i=1,s=node;while((s=s.previousElementSibling))if(s.tagName===node.tagName)i++;
    parts.unshift(node.tagName.toLowerCase()+':nth-of-type('+i+')');node=node.parentElement;
  }
  return 'body > '+parts.join(' > ');
}
function textOf(el){return(el.textContent||'').replace(/\\s+/g,' ').trim().slice(0,160)}
function anchorFor(el,x,y){var r=el.getBoundingClientRect();return{selector:selectorFor(el),text:textOf(el)||null,offsetX:r.width?Math.min(1,Math.max(0,(x-r.left)/r.width)):0,offsetY:r.height?Math.min(1,Math.max(0,(y-r.top)/r.height)):0,pageX:Math.round(x+scrollX),pageY:Math.round(y+scrollY),viewportWidth:innerWidth,viewportHeight:innerHeight,breakpoint:bp(innerWidth),devicePixelRatio:window.devicePixelRatio||1,userAgent:navigator.userAgent}}
function findByText(t){if(!t)return null;var key=t.slice(0,60),els=document.body.getElementsByTagName('*'),best=null;for(var i=0;i<els.length&&i<5000;i++){var e=els[i];if(e.closest&&e.closest('[data-hitchflow-ui]'))continue;var tx=textOf(e);if(tx.slice(0,60)===key){if(!best||e.contains(best)===false)best=e}}return best}
function resolve(a){var el=null;try{if(a.selector)el=document.querySelector(a.selector)}catch(e){}
  if(el&&a.text&&textOf(el).slice(0,40)!==a.text.slice(0,40)){var c=findByText(a.text);if(c)el=c}
  if(!el&&a.text)el=findByText(a.text);
  if(el){var r=el.getBoundingClientRect();if(r.width||r.height)return{x:r.left+scrollX+a.offsetX*r.width,y:r.top+scrollY+a.offsetY*r.height,ok:true}}
  return{x:a.pageX,y:a.pageY,ok:false}}
var STYLE='[data-hitchflow-ui]{all:initial}.hf-pin{position:absolute;transform:translate(-50%,-100%);min-width:26px;height:26px;padding:0 7px;border-radius:13px 13px 13px 2px;border:2px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,.35);font:600 12px/22px system-ui,sans-serif;color:#fff;text-align:center;cursor:pointer;pointer-events:auto;box-sizing:border-box}.hf-pin.open{background:#e11d48}.hf-pin.in_progress{background:#d97706}.hf-pin.resolved{background:#16a34a;opacity:.75}.hf-pin.draft{background:#2563eb}.hf-pin.focus{outline:3px solid #2563eb;outline-offset:2px}.hf-box{position:fixed;pointer-events:none;border:2px solid #2563eb;background:rgba(37,99,235,.08);border-radius:2px;z-index:2147483646;display:none}';
function ensure(){if(layer&&document.body.contains(layer))return;var st=document.createElement('style');st.setAttribute('data-hitchflow-ui','');st.textContent=STYLE;document.head.appendChild(st);
  layer=document.createElement('div');layer.setAttribute('data-hitchflow-ui','');layer.style.cssText='position:absolute;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none';document.body.appendChild(layer);
  box=document.createElement('div');box.setAttribute('data-hitchflow-ui','');box.className='hf-box';document.body.appendChild(box)}
function render(){if(!document.body)return;ensure();layer.innerHTML='';var detached=[];
  pins.forEach(function(p){var at=resolve(p.anchor);if(!at.ok)detached.push(p.id);var b=document.createElement('button');b.type='button';b.className='hf-pin '+p.status+(p.id===focusId?' focus':'');b.textContent=p.label;b.title=p.title||'';b.style.left=at.x+'px';b.style.top=at.y+'px';b.addEventListener('click',function(e){e.preventDefault();e.stopPropagation();send({type:'open',id:p.id})});layer.appendChild(b)});
  send({type:'detached',ids:detached})}
var t=null;function later(){clearTimeout(t);t=setTimeout(render,120)}
addEventListener('resize',later);
document.addEventListener('click',function(e){if(mode==='comment')return;var a=e.target&&e.target.closest?e.target.closest('a[href]'):null;if(!a)return;var h=a.getAttribute('href'),m=mapUrl(h);if(m!==h)a.setAttribute('href',m)},true);
document.addEventListener('submit',function(e){if(EMBED)return;e.preventDefault();e.stopPropagation();send({type:'blocked',what:'form'})},true);
function under(e){var el=document.elementFromPoint(e.clientX,e.clientY);if(!el||el.closest('[data-hitchflow-ui]'))return null;return el}
document.addEventListener('mousemove',function(e){if((mode!=='comment'&&mode!=='edit')||!box||editing)return;var el=under(e);if(!el){box.style.display='none';return}var r=el.getBoundingClientRect();box.style.display='block';box.style.left=r.left+'px';box.style.top=r.top+'px';box.style.width=r.width+'px';box.style.height=r.height+'px'},true);
/* Screenshots: the viewport as it looks now, with a marker where the pin goes. */
var libWait=[],shotSeq=0;
function loadLib(cb){if(window.modernScreenshot)return cb(window.modernScreenshot);libWait.push(cb);if(libWait.length>1)return;
  var done=function(){var w=libWait;libWait=[];w.forEach(function(f){f(window.modernScreenshot||null)})};
  var sc=document.createElement('script');sc.src=(CFG.app||location.origin)+'/api/review-capture';sc.setAttribute('data-hitchflow-ui','');sc.onload=done;sc.onerror=done;(document.head||document.documentElement).appendChild(sc)}
/* The library reads browser-default styles from a helper iframe; in this sandboxed page that iframe
   would be cross-origin, so it gets a hidden shadow root with the same defaults instead. */
function defaultsBox(){var host=document.createElement('div');host.setAttribute('data-hitchflow-ui','');
  host.style.cssText='all:initial;position:fixed;left:-99999px;top:0;width:1000px;visibility:hidden;pointer-events:none';
  document.documentElement.appendChild(host);var body=document.createElement('div');host.attachShadow({mode:'open'}).appendChild(body);
  return{contentWindow:{document:{createElement:function(n){return document.createElement(n)},createElementNS:function(ns,n){return document.createElementNS(ns,n)},body:body},getComputedStyle:function(el,p){return getComputedStyle(el,p)}},remove:function(){host.remove()}}}
function capture(x,y,id){var w=innerWidth,h=innerHeight,sx=scrollX,sy=scrollY,scale=Math.min(1,1280/Math.max(1,w));
  loadLib(function(ms){if(!ms)return send({type:'shot',id:id,error:'unavailable'});
    ms.createContext(document.documentElement,{scale:scale,timeout:8000,backgroundColor:'#ffffff',filter:function(n){return!(n.nodeType===1&&n.hasAttribute&&n.hasAttribute('data-hitchflow-ui'))}})
    .then(function(ctx){ctx.sandbox=defaultsBox();var end=function(){try{ms.destroyContext(ctx)}catch(e){}};
      return ms.domToCanvas(ctx).then(function(c){end();return c},function(err){end();throw err})})
    .then(function(full){var c=document.createElement('canvas');c.width=Math.round(w*scale);c.height=Math.round(h*scale);var ctx=c.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,c.width,c.height);
      ctx.drawImage(full,sx*scale,sy*scale,w*scale,h*scale,0,0,c.width,c.height);
      ctx.beginPath();ctx.arc(x*scale,y*scale,9,0,Math.PI*2);ctx.fillStyle='rgba(225,29,72,.92)';ctx.fill();ctx.lineWidth=3;ctx.strokeStyle='#fff';ctx.stroke();
      c.toBlob(function(b){send(b?{type:'shot',id:id,blob:b}:{type:'shot',id:id,error:'empty'})},'image/jpeg',0.82)})
    .catch(function(err){send({type:'shot',id:id,error:String(err&&err.message||err)})})})}
/* Edit text mode: the clicked text becomes editable in place; the change is reported as a
   suggestion and the page is put back as it was. */
var editing=null;
function textTarget(el){for(var n=el,i=0;n&&n!==document.body&&i<4;n=n.parentElement,i++){for(var c=n.firstChild;c;c=c.nextSibling)if(c.nodeType===3&&c.nodeValue.trim())return(n.textContent||'').length<=4000?n:null}return null}
function norm(t){return(t||'').replace(/\\s+/g,' ').trim()}
function endEdit(save){var ed=editing;if(!ed)return;editing=null;var el=ed.el,after=el.innerText!=null?el.innerText:el.textContent;
  el.removeEventListener('keydown',ed.key,true);el.removeEventListener('blur',ed.blur,true);el.removeAttribute('contenteditable');el.style.outline=ed.outline;el.innerHTML=ed.html;
  if(save&&norm(after)!==ed.before)send({type:'suggest',anchor:ed.anchor,path:realPath(),title:document.title,before:ed.before,after:norm(after),shot:ed.shot})}
function startEdit(el,e){endEdit(true);var id=++shotSeq;
  editing={el:el,html:el.innerHTML,before:norm(el.innerText!=null?el.innerText:el.textContent),outline:el.style.outline,anchor:anchorFor(el,e.clientX,e.clientY),shot:id};
  editing.key=function(k){if(k.key==='Escape'){k.preventDefault();endEdit(false)}else if(k.key==='Enter'&&!k.shiftKey){k.preventDefault();endEdit(true)}};
  editing.blur=function(){setTimeout(function(){if(editing&&editing.el===el)endEdit(true)},0)};
  capture(e.clientX,e.clientY,id);
  try{el.contentEditable='plaintext-only'}catch(x){el.contentEditable='true'}
  el.style.outline='2px solid #2563eb';el.addEventListener('keydown',editing.key,true);el.addEventListener('blur',editing.blur,true);el.focus();
  var r=document.createRange();r.selectNodeContents(el);var sel=getSelection();if(sel){sel.removeAllRanges();sel.addRange(r)}}
document.addEventListener('click',function(e){if(mode!=='edit')return;var el=under(e);if(!el)return;if(editing&&editing.el.contains(el))return;e.preventDefault();e.stopPropagation();if(box)box.style.display='none';var t=textTarget(el);if(t)startEdit(t,e);else send({type:'notext'})},true);
document.addEventListener('click',function(e){if(mode!=='comment')return;var el=under(e);if(!el)return;e.preventDefault();e.stopPropagation();if(box)box.style.display='none';var id=++shotSeq;send({type:'place',anchor:anchorFor(el,e.clientX,e.clientY),path:realPath(),title:document.title,shot:id});setTimeout(function(){capture(e.clientX,e.clientY,id)},30)},true);
addEventListener('message',function(e){if(e.source!==PEER()||(EMBED&&e.origin!==CFG.app)||!e.data||e.data.source!=='hitchflow-app')return;var m=e.data;
  if(m.type==='ready'){if(document.body)hello()}
  else if(m.type==='mode'){if(m.mode!=='edit')endEdit(false);mode=m.mode;if(box)box.style.display='none';document.documentElement.style.cursor=mode==='comment'?'crosshair':mode==='edit'?'text':''}
  else if(m.type==='pins'){pins=m.pins||[];render()}
  else if(m.type==='focus'){focusId=m.id;render();var p=pins.filter(function(x){return x.id===m.id})[0];if(p){var at=resolve(p.anchor);scrollTo({top:Math.max(0,at.y-innerHeight/3),behavior:'smooth'})}}
});
var mo=null;function hello(){send({type:'hello',path:realPath()+location.search,title:document.title,width:innerWidth,height:document.documentElement.scrollHeight});ensure();render();
  if(!mo&&window.MutationObserver){mo=new MutationObserver(function(ms){for(var i=0;i<ms.length;i++){var n=ms[i].target;if(n&&n.closest&&n.closest('[data-hitchflow-ui]'))continue;later();return}});mo.observe(document.body,{childList:true,subtree:true,attributes:false})}}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',hello);else hello();
addEventListener('load',later);
}`;
}

export function agentScript(config: AgentConfig): string {
	return `<script data-hitchflow-agent>(${agentCode(config)})(function(){return parent});</script>`;
}

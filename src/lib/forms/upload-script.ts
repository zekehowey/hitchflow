// The script a site adds once (Site settings › Custom code, or an Embed on the form's page). It
// turns file inputs marked data-hitchflow-upload into uploads that go straight to Hitchflow, and
// puts links to the files in a hidden field, so the form submits to Webflow as usual (no file
// field, so no paid plan needed). Plain ES2017, inlined into the response.

export interface UploadScriptConfig {
	/** e.g. https://app.example.com/api/form-uploads/<public key> */
	endpoint: string;
	maxMb: number;
	/** MIME types for the file picker. */
	accept: string[];
	/** Cloudflare Turnstile site key, when the deployment has one. */
	turnstile: string | null;
}

export function uploadScript(config: UploadScriptConfig): string {
	return `/* Hitchflow form uploads */
(function(){
var C=${JSON.stringify(config).replace(/</g, '\\u003c')};
if(window.__hitchflowUploads)return;window.__hitchflowUploads=true;
var css='.hf-up{list-style:none;margin:.5em 0 0;padding:0;font-size:.875em}.hf-up li{display:flex;gap:.5em;align-items:center;margin:.25em 0}.hf-up .hf-err{color:#b91c1c}.hf-up button{background:none;border:0;cursor:pointer;color:inherit;opacity:.6;padding:0 .25em}';
var st=document.createElement('style');st.textContent=css;document.head.appendChild(st);
function formName(f){return f.getAttribute('data-name')||f.getAttribute('name')||f.id||''}
function size(n){return n<1048576?Math.max(1,Math.round(n/1024))+' KB':(n/1048576).toFixed(1)+' MB'}
/* Turnstile, when configured: a fresh token for every upload. */
var ts=null;
function token(){if(!C.turnstile)return Promise.resolve(null);
  return(ts||(ts=new Promise(function(ok,no){window.__hfTs=function(){ok(window.turnstile)};var s=document.createElement('script');s.src='https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=__hfTs';s.async=true;s.onerror=no;document.head.appendChild(s)}))).then(function(t){
    return new Promise(function(ok,no){var box=document.createElement('div');box.style.display='none';document.body.appendChild(box);
      t.render(box,{sitekey:C.turnstile,size:'invisible',callback:function(v){ok(v);setTimeout(function(){box.remove()},0)},'error-callback':function(){no(new Error('Verification failed'))}})})})}
function setup(input){
  if(input.__hf)return;input.__hf=1;
  var form=input.form||input.closest('form');if(!form)return;
  var field=input.getAttribute('data-name')||input.name||'Files';
  var required=input.required;input.required=false;
  /* The file input itself is never submitted: Webflow refuses files on plans without uploads. */
  input.removeAttribute('name');
  if(!input.accept)input.accept=C.accept.join(',');
  var max=Math.min(C.maxMb,Number(input.getAttribute('data-max-mb'))||C.maxMb);
  var hidden=document.createElement('input');hidden.type='hidden';hidden.name=field;form.appendChild(hidden);
  var list=document.createElement('ul');list.className='hf-up';list.setAttribute('aria-live','polite');input.insertAdjacentElement('afterend',list);
  var files=[],busy=0;
  function sync(){hidden.value=files.filter(function(f){return f.url}).map(function(f){return f.url}).join('\\n')}
  function upload(file){
    var item={name:file.name},li=document.createElement('li');list.appendChild(li);files.push(item);
    function show(text,err){li.textContent='';var s=document.createElement('span');s.textContent=text;if(err)s.className='hf-err';li.appendChild(s);
      var x=document.createElement('button');x.type='button';x.setAttribute('aria-label','Remove '+file.name);x.textContent='×';
      x.onclick=function(){files.splice(files.indexOf(item),1);li.remove();sync()};li.appendChild(x)}
    if(file.size>max*1048576){show(file.name+': larger than '+max+' MB',1);item.error=1;return}
    show('Uploading '+file.name+'…');busy++;
    token().then(function(t){return fetch(C.endpoint+'/sign',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({name:file.name,type:file.type,size:file.size,form:formName(form),field:field,turnstile:t})})})
    .then(function(r){return r.json().then(function(j){if(!r.ok)throw new Error(j.message||'Upload refused');return j})})
    .then(function(j){return fetch(j.uploadUrl,{method:'PUT',headers:{'content-type':file.type||'application/octet-stream'},body:file})
      .then(function(r){return r.json().then(function(k){if(!r.ok)throw new Error(k.message||'Upload failed');item.id=j.id;item.token=j.token;item.url=j.fileUrl})})})
    .then(function(){show('✓ '+file.name+' ('+size(file.size)+')');sync()},function(e){item.error=1;show(file.name+': '+(e&&e.message||'Upload failed'),1)})
    .then(function(){busy--})}
  input.addEventListener('change',function(){var chosen=[].slice.call(input.files||[]);input.value='';chosen.forEach(upload)});
  form.addEventListener('submit',function(e){
    var stop=function(m){e.preventDefault();e.stopImmediatePropagation();alert(m)};
    if(busy)return stop('Please wait: files are still uploading.');
    if(required&&!files.some(function(f){return f.url}))return stop('Please add a file.');
    var done=files.filter(function(f){return f.id}).map(function(f){return{id:f.id,token:f.token}});
    if(done.length&&navigator.sendBeacon)navigator.sendBeacon(C.endpoint+'/confirm',new Blob([JSON.stringify({files:done})],{type:'text/plain'}));
  },true)}
function scan(){[].forEach.call(document.querySelectorAll('input[type=file][data-hitchflow-upload]'),setup)}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',scan);else scan();
setTimeout(scan,1500);
})();
`;
}

/**
 * A tiny loader for the script above, small enough to register with Webflow as an inline script
 * through the Webflow app (Webflow pins hosted scripts to a hash, which would break whenever the
 * script changes with an upgrade).
 */
export function uploadLoader(scriptUrl: string): string {
	return `(function(){if(document.querySelector('script[data-hitchflow-uploads]'))return;var s=document.createElement('script');s.src=${JSON.stringify(scriptUrl).replace(/</g, '\\u003c')};s.defer=true;s.setAttribute('data-hitchflow-uploads','');document.head.appendChild(s)})();`;
}

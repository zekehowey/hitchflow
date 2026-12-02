// The review embed script: a site adds it once (Site settings › Custom code, in the head), and
// it stays dormant for visitors. Opening the site with ?hf_review=<share link token> starts a
// review: the comments panel (served by the app, in an iframe) docks on the right, and the
// review agent runs on the live page. The review lasts for the browser tab (sessionStorage), so
// it survives navigation, and works where the proxy can't reach: password-protected sites,
// pages behind a login, anything the reviewer's browser can open. Plain ES2017.
import { agentCode } from './agent';

export const EMBED_PARAM = 'hf_review';

export function embedScript(config: { app: string }): string {
	const agent = agentCode({ base: '', host: '', app: config.app });
	return `/* Hitchflow review */
(function(){
if(window.__hitchflowReview)return;window.__hitchflowReview=true;
var APP=${JSON.stringify(config.app).replace(/</g, '\\u003c')},KEY='hitchflow:review',PARAM='${EMBED_PARAM}';
function store(){try{return window.sessionStorage}catch(e){return null}}
var ss=store(),st=null;
function load(){try{return JSON.parse(ss&&ss.getItem(KEY)||'null')}catch(e){return null}}
function save(){try{if(ss){if(st)ss.setItem(KEY,JSON.stringify(st));else ss.removeItem(KEY)}}catch(e){}}
var q;try{q=new URLSearchParams(location.search)}catch(e){return}
var given=q.get(PARAM);
if(given!==null){
  q.delete(PARAM);
  try{history.replaceState(history.state,'',location.pathname+(q.toString()?'?'+q:'')+location.hash)}catch(e){}
  st=given&&given!=='off'?{t:given,open:true}:null;save();
}else st=load();
if(!st||typeof st.t!=='string'||!/^[A-Za-z0-9_-]{10,200}$/.test(st.t))return;
var frame=null;
function layout(open){if(!frame)return;
  frame.style.cssText=open
    ?'all:initial;position:fixed;top:0;right:0;width:400px;max-width:100vw;height:100vh;height:100dvh;border:0;border-left:1px solid rgba(0,0,0,.12);box-shadow:-6px 0 24px rgba(0,0,0,.12);background:#fff;z-index:2147483647;color-scheme:normal'
    :'all:initial;position:fixed;right:16px;bottom:16px;width:56px;height:56px;border:0;border-radius:28px;overflow:hidden;box-shadow:0 4px 14px rgba(0,0,0,.25);background:transparent;z-index:2147483647;color-scheme:normal'}
function mount(){if(frame&&frame.isConnected)return;
  frame=document.createElement('iframe');frame.setAttribute('data-hitchflow-ui','');frame.title='Review comments';frame.allow='clipboard-write';
  var p=[];if(st.open===false)p.push('open=0');if(st.thread)p.push('thread='+encodeURIComponent(st.thread));
  frame.src=APP+'/r/'+encodeURIComponent(st.t)+'/embed'+(p.length?'?'+p.join('&'):'');
  if(st.thread){delete st.thread;save()}
  layout(st.open!==false);(document.body||document.documentElement).appendChild(frame)}
addEventListener('message',function(e){if(!frame||e.source!==frame.contentWindow||e.origin!==APP)return;var m=e.data;if(!m||m.source!=='hitchflow-app')return;
  if(m.type==='panel'){st.open=!!m.open;save();layout(st.open)}
  else if(m.type==='exit'){st=null;save();location.reload()}
  else if(m.type==='navigate'&&typeof m.path==='string'){var u;try{u=new URL(m.path,location.href)}catch(x){return}
    if(u.origin!==location.origin)return;if(typeof m.thread==='string')st.thread=m.thread;save();location.assign(u.pathname+u.search+u.hash)}
});
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mount);else mount();
(${agent})(function(){return frame&&frame.contentWindow});
})();
`;
}

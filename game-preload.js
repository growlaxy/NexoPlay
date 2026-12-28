'use strict';
// Isolated, sandboxed preload for the game only. No app bridge or Node
// functions are exposed to the page. Only volume and a frame preference
// are forwarded to the page as scalar values.
const {contextBridge,ipcRenderer,webFrame} = require('electron');

function installMixer(initial) {
  let volume = initial;
  const mediaProto = HTMLMediaElement.prototype;
  const original = Object.getOwnPropertyDescriptor(mediaProto,'volume');
  const desired = new WeakMap();
  const linked = new WeakSet();
  const mediaRefs = new Set();
  const masterRefs = new Set();
  const cleanup = new FinalizationRegistry(ref => {
    mediaRefs.delete(ref);
    masterRefs.delete(ref);
  });
  function weakTrack(set, obj) {
    const ref = new WeakRef(obj);
    set.add(ref); cleanup.register(obj,ref);
  }
  function applyMedia(media) {
    const requested = desired.get(media);
    const effective = requested * (linked.has(media) ? 1 : volume);
    if (Math.abs(original.get.call(media)-effective)>1e-7) original.set.call(media,effective);
  }
  function watch(media) {
    if (!desired.has(media)) {
      desired.set(media,original.get.call(media));
      weakTrack(mediaRefs,media);
      applyMedia(media);
    }
  }
  if (original?.configurable && original.get && original.set) {
    // Preserve in-game volume settings while the tab multiplier changes.
    Object.defineProperty(mediaProto,'volume',{
      ...original,
      get(){return desired.has(this) ? desired.get(this) : original.get.call(this);},
      set(value){
        const n=Number(value);
        if (!Number.isFinite(n) || n<0 || n>1) return original.set.call(this,n);
        watch(this);
        desired.set(this,n);
        applyMedia(this);
      }
    });
    const play = mediaProto.play;
    mediaProto.play = function(...args) {
      watch(this);
      return play.apply(this,args);
    };
    for (const event of ['play','loadedmetadata','canplay']) {
      document.addEventListener(event, e => {
        if (e.target instanceof HTMLMediaElement) watch(e.target);
      },true);
    }
  }
  if (typeof AudioContext!=='undefined' && typeof AudioNode!=='undefined') {
    const connect=AudioNode.prototype.connect, disconnect=AudioNode.prototype.disconnect;
    const masters=new WeakMap();
    function masterFor(ctx) {
      let gain=masters.get(ctx);
      if (!gain) {
        gain=ctx.createGain();
        gain.gain.value=volume;
        connect.call(gain,ctx.destination);
        masters.set(ctx,gain);
        weakTrack(masterRefs,gain);
      }
      return gain;
    }
    // Route connections into the real-time hardware destination through
    // one gain per context. Leave offline audio and analysis nodes intact.
    AudioNode.prototype.connect=function(target,...args) {
      if (this.context instanceof AudioContext && target===this.context.destination) {
        connect.call(this,masterFor(this.context),...args);
        return target;
      }
      return connect.call(this,target,...args);
    };
    AudioNode.prototype.disconnect=function(...args) {
      if (args.length && args[0]===this.context.destination && masters.has(this.context)) {
        args[0]=masters.get(this.context);
      }
      return disconnect.apply(this,args);
    };
    const fromMedia=AudioContext.prototype.createMediaElementSource;
    AudioContext.prototype.createMediaElementSource=function(element) {
      const node=fromMedia.call(this,element);
      linked.add(element);
      if(desired.has(element)) applyMedia(element);
      return node;
    };
  }
  window.addEventListener('nexo-volume-level',event=>{
    if (!Number.isFinite(event.detail)) return;
    volume=Math.min(1,Math.max(0,event.detail));
    for (const ref of mediaRefs) {
      const value=ref.deref();
      if (value) applyMedia(value); else mediaRefs.delete(ref);
    }
    for (const ref of masterRefs) {
      const value=ref.deref();
      if (value && value.context.state!=='closed') value.gain.value=volume;
      else masterRefs.delete(ref);
    }
  });
}
const level = Number(process.argv.find(x=>x.startsWith('--nexo-volume='))?.split('=')[1]);
try {
  contextBridge.executeInMainWorld({func:installMixer,args:[Number.isFinite(level)?level/100:1]});
} catch { /* Native mute remains available even in incompatible pages. */ }
ipcRenderer.on('nexo:volume',(_event,value)=>{
  if (!Number.isFinite(value)) return;
  window.dispatchEvent(new CustomEvent('nexo-volume-level',{detail:value/100}));
});
// Schedule only the requested frames while reduced. A single timer and
// at most one native frame serve the entire queue. Unrelated page timers,
// clocks and network calls are never changed.
function installFrameOption() {
  const next=window.requestAnimationFrame, cancel=window.cancelAnimationFrame;
  const delay=window.setTimeout.bind(window), clear=window.clearTimeout.bind(window);
  const queue=new Map();
  let fps=0,timer=null,frame=null,id=0x40000000,last=-Infinity,flushing=false;
  function unschedule() {
    if (timer!==null) clear(timer);
    if (frame!==null) cancel.call(window,frame);
    timer=frame=null;
  }
  function draw() {
    timer=null;
    if (queue.size) frame=next.call(window,step);
  }
  function schedule(){
    if(flushing||timer!==null||frame!==null||!queue.size)return;
    // Request a real frame close to the deadline, instead of requesting
    // and discarding frames on every refresh of the monitor.
    const wait=fps ? last+1000/fps-performance.now()-9 : 0;
    if(wait>0)timer=delay(draw,wait);
    else draw();
  }
  function step(time) {
    frame=null;
    if(fps && time-last<1000/fps-0.75){schedule();return;}
    last=time;
    flushing=true;
    for(const key of Array.from(queue.keys())){
      const callback=queue.get(key);
      if (!callback) continue;
      queue.delete(key);
      try { callback.call(window,time); } catch (error) { window.reportError(error); }
    }
    flushing=false;
    if(!fps && window.cancelAnimationFrame===cancelQueued)window.cancelAnimationFrame=cancel;
    schedule();
  }
  function request(callback){
    if(!fps||typeof callback!=='function')return next.call(window,callback);
    id=id===0x7fffffff?0x40000000:id+1;
    queue.set(id,callback);
    schedule();
    return id;
  }
  function cancelQueued(handle){
    if(!queue.delete(Number(handle)))cancel.call(window,handle);
    if(!queue.size)unschedule();
  }
  window.addEventListener('nexo-frame-option',e=>{
    const value=[1,5,10,15,30].includes(e.detail)?e.detail:0;
    if(fps===value)return;
    unschedule();
    fps=value;last=-Infinity;
    if(fps){
      if(window.requestAnimationFrame===next)window.requestAnimationFrame=request;
      if(window.cancelAnimationFrame===cancel)window.cancelAnimationFrame=cancelQueued;
    }else{
      if(window.requestAnimationFrame===request)window.requestAnimationFrame=next;
      if(!queue.size && window.cancelAnimationFrame===cancelQueued)window.cancelAnimationFrame=cancel;
    }
    schedule();
  });
}
let trimTask,reduced=false,optionInstalled=false;
ipcRenderer.on('nexo:reduced',(_event,small,rate)=>{
  if (small && !reduced) {
    trimTask=setTimeout(()=>{try{webFrame.clearCache();}catch{}},850);
  } else if (!small) clearTimeout(trimTask);
  reduced=small;
  try {
    if(small && rate && !optionInstalled){
      contextBridge.executeInMainWorld({func:installFrameOption});
      optionInstalled=true;
    }
    if(optionInstalled)window.dispatchEvent(new CustomEvent('nexo-frame-option',{detail:small?rate:0}));
  } catch { /* Incompatible animation engines retain their normal timing. */ }
});

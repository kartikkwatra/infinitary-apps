import React from "react";
import {IconButton} from "../core/IconButton.jsx";
import {KeyCap} from "../core/KeyCap.jsx";
const vicoS={fill:"none",stroke:"currentColor",strokeWidth:1.5,strokeLinecap:"round",strokeLinejoin:"round"};
const VIco={
  x:<svg width="16" height="16" viewBox="0 0 24 24" {...vicoS}><path d="M18 6 6 18M6 6l12 12"/></svg>,
  check:<svg width="16" height="16" viewBox="0 0 24 24" {...vicoS}><path d="M20 6 9 17l-5-5"/></svg>,
  phone:<svg width="16" height="16" viewBox="0 0 24 24" {...vicoS}><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg>,
  phoneOff:<svg width="14" height="14" viewBox="0 0 24 24" {...vicoS}><path d="M10.68 13.31a16 16 0 0 0 3.41 2.6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7 2 2 0 0 1 1.72 2v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.42 19.42 0 0 1-3.33-2.67m-2.67-3.34a19.79 19.79 0 0 1-3.07-8.63A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91M22 2 2 22"/></svg>,
  mic:<svg width="14" height="14" viewBox="0 0 24 24" {...vicoS}><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3ZM19 10v2a7 7 0 0 1-14 0v-2M12 19v3"/></svg>,
  micOff:<svg width="14" height="14" viewBox="0 0 24 24" {...vicoS}><path d="m2 2 20 20M18.89 13.23A7.12 7.12 0 0 0 19 12v-2M5 10v2a7 7 0 0 0 12 5M15 9.34V5a3 3 0 0 0-5.68-1.33M9 9v3a3 3 0 0 0 5.12 2.12M12 19v3"/></svg>,
  up:<svg width="16" height="16" viewBox="0 0 24 24" {...vicoS}><path d="m5 12 7-7 7 7M12 19V5"/></svg>
};
function Waveform({level=0.6,height=28}){
  const ref=React.useRef(null);
  const levelRef=React.useRef(level);levelRef.current=level;
  React.useEffect(()=>{
    const canvas=ref.current,ctx=canvas.getContext("2d");
    const dpr=window.devicePixelRatio||1;
    let raf,w=0,accent="#7fdcff",lastRead=0;
    function frame(now){
      if(now-lastRead>400){accent=(getComputedStyle(canvas).getPropertyValue("--accent")||accent).trim();lastRead=now;}
      const cw=canvas.clientWidth;
      if(cw!==w){w=cw;canvas.width=w*dpr;canvas.height=height*dpr;}
      ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,w,height);
      const n=Math.floor(w/5);
      ctx.fillStyle=accent;
      for(let i=0;i<n;i++){
        const ph=now/180+i*0.9;
        const env=Math.exp(-Math.pow((i-n/2)/(n/2.6),2)); // taper at both ends
        const h=Math.max(2,(Math.sin(ph)*0.5+0.5)*(0.3+0.7*levelRef.current)*height*env);
        ctx.globalAlpha=0.4+0.6*env;
        ctx.fillRect(i*5,(height-h)/2,2.5,h);
      }
      raf=requestAnimationFrame(frame);
    }
    raf=requestAnimationFrame(frame);
    return ()=>cancelAnimationFrame(raf);
  },[height]);
  return <canvas ref={ref} style={{width:"100%",height,display:"block"}}></canvas>;
}
// The mock of the app's call row (src/renderer/src/design/voice/CallControls.tsx is the reference), its time standing still.
function CallRow({call,mutedWords}){
  const words=call.state==="connecting"?"Connecting…":call.muted&&!call.heldOpen?mutedWords:null;
  const muted=call.muted?{color:"var(--fg-1)",background:"var(--bg-3)",boxShadow:"inset 0 0 0 1px var(--line-2)"}:{};
  return <div role="group" aria-label="Call" style={{display:"flex",alignItems:"center",gap:8,height:32,paddingBottom:6,margin:"0 3px",flex:"none",boxSizing:"border-box"}}>
    <IconButton label="End call" tone="danger" onClick={call.onEnd} style={{width:26,height:26}}>{VIco.phoneOff}</IconButton>
    <div style={{flex:1,minWidth:0,display:"flex",alignItems:"center",height:24}}>
      {words?<span style={{fontSize:"var(--text-xs)",color:"var(--fg-3)"}}>{words}</span>:call.working?<span style={{flex:1,height:1.5,background:"var(--hot)",opacity:0.45}}></span>:<Waveform level={0.6} height={24}/>}
    </div>
    {call.liveAt!==null&&<span style={{fontFamily:"var(--font-mono)",fontSize:"var(--text-xs)",color:"var(--fg-2)"}}>0:07</span>}
    <IconButton label="Mute" aria-pressed={call.muted} onClick={call.onMute} style={{width:26,height:26,...muted}}>{call.muted?VIco.micOff:VIco.mic}</IconButton>
  </div>;
}
// An odd number of ``` fence lines before the caret: Enter adds a line there.
function insideOpenFence(text,caret){
  return text.slice(0,caret).split("\n").filter((line)=>/^[ \t]*```/.test(line)).length%2===1;
}
const MAX_LINES=8;
// The mock of the app's composer (the app's src/renderer/src/design/voice/VoiceInput.tsx is the reference):
// a pill at one line, growing upward to 8 lines with the radius held at --prompt-radius; the foot row
// (hint + send) appears once the draft is multi-line, and recording keeps the draft on screen.
export function VoiceInput({mode="idle",keybindHint="type, or press/hold right ⌥ to talk",disabled=false,value="",onChange,level=0.6,onActivate,onAbandon,onAccept,onSubmit,onFocusChange,onKeystroke,call,interrupt,width=560,style}){
  const [focus,setFocus]=React.useState(false);
  const [wrapped,setWrapped]=React.useState(false);
  const [fence,setFence]=React.useState(false);
  const ref=React.useRef(null);
  const recording=mode==="recording";
  const onCall=Boolean(call&&call.face);
  const sendable=Boolean(value&&value.trim());
  const multiLine=value.includes("\n")||wrapped;
  const foot=multiLine||recording;
  const showText=!(recording&&!value);
  React.useLayoutEffect(()=>{
    const el=ref.current;if(!el)return;
    const line=parseFloat(getComputedStyle(el).lineHeight)||24.8;
    el.style.height="auto";
    const content=value?el.scrollHeight:line;
    el.style.height=Math.max(line,Math.min(content,MAX_LINES*line))+"px";
    el.style.overflowY=content>MAX_LINES*line?"auto":"hidden";
    setWrapped(content>line*1.5);
  },[value,width,foot]);
  const shell={display:"flex",flexDirection:"column",width,boxSizing:"border-box",minHeight:"var(--prompt-height)",padding:"0 10px",borderRadius:"var(--prompt-radius)",background:"transparent",border:"1px solid "+(recording||onCall||focus?"var(--line-2)":"var(--line-1)"),boxShadow:recording||onCall?"var(--glow-accent)":focus?"var(--focus-ring)":"var(--shadow-1)",transition:"border-color var(--dur-med) var(--ease-out),box-shadow var(--dur-med) var(--ease-out)",...style};
  const send=<IconButton label="Submit" tone="accent" onClick={onSubmit} style={{background:"var(--accent-dim)",flexShrink:0}}>{VIco.up}</IconButton>;
  // Just before Call or Submit while the first mate works; over the empty field's end, so the hint keeps its place.
  const stop=interrupt&&!disabled?<IconButton label={interrupt.stopping?"Interrupting…":"Interrupt your first mate"} onClick={interrupt.stopping?undefined:interrupt.onInterrupt} style={{flexShrink:0,opacity:interrupt.stopping?0.4:1}}><svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><rect x="4.5" y="4.5" width="15" height="15" rx="3"/></svg></IconButton>:null;
  const keys=(e)=>{
    if(e.key!=="Enter"){onKeystroke&&onKeystroke();return;}
    e.preventDefault();
    if(e.nativeEvent.isComposing||e.keyCode===229||recording)return;
    const el=e.currentTarget;
    const newline=!(e.metaKey||e.ctrlKey)&&(e.shiftKey||e.altKey||insideOpenFence(el.value,el.selectionStart));
    if(newline){el.setRangeText("\n",el.selectionStart,el.selectionEnd,"end");onChange&&onChange({target:el});return;}
    if(sendable&&onSubmit)onSubmit();
  };
  // Plain click focuses the input for typing; voice activation is keybind-only (onActivate is wired by the host to the key, not to click).
  // Disabled (the first-launch gate): no typing, no submit; the stage's caption says what to do.
  return <div style={shell}>
    {showText&&<div style={{display:"flex",alignItems:"center",gap:10,flex:"1 0 auto",padding:"12px 0",position:"relative"}}>
      <textarea ref={ref} data-voice-input-field="" rows={1} value={value} disabled={disabled} readOnly={recording} onChange={onChange}
        onFocus={()=>{setFocus(true);onFocusChange&&onFocusChange(true);}} onBlur={()=>{setFocus(false);onFocusChange&&onFocusChange(false);}}
        onKeyDown={keys} onSelect={(e)=>setFence(insideOpenFence(e.currentTarget.value,e.currentTarget.selectionStart))} placeholder={keybindHint}
        style={{flex:1,minWidth:0,resize:"none",background:"transparent",border:"none",outline:"none",fontFamily:"var(--font-ui)",fontSize:"var(--text-md)",lineHeight:"var(--leading-body)",color:"var(--fg-1)",padding:"0 8px",paddingRight:foot?50:8,opacity:recording?0.55:1}}/>
      {!foot&&stop?<span style={value?{display:"flex",margin:"-4px 0"}:{position:"absolute",insetBlock:0,insetInlineEnd:call&&call.onCall&&!onCall?42:0,display:"flex",alignItems:"center"}}>{stop}</span>:null}
      {!foot&&sendable&&!disabled?send:!foot&&!disabled&&call&&call.onCall&&!onCall?<IconButton label="Call your first mate" onClick={call.onCall} style={{flexShrink:0,margin:"-4px 0"}}>{VIco.phone}</IconButton>:null}
    </div>}
    {foot&&<div style={{display:"flex",alignItems:"center",gap:10,paddingBottom:recording&&!showText?0:8,minHeight:recording&&!showText?50:undefined}}>
      {recording?<>
        <IconButton label="Abandon" tone="danger" onClick={onAbandon}>{VIco.x}</IconButton>
        <div style={{flex:1,minWidth:0}}><Waveform level={level}/></div>
        <IconButton label="Accept" tone="ok" onClick={onAccept}>{VIco.check}</IconButton>
        {stop}
        {send}
      </>:<>
        <span style={{flex:1,display:"flex",alignItems:"center",gap:4,padding:"0 8px",fontSize:"var(--text-sm)",color:"var(--fg-3)"}}>
          {fence?<>in a code block <KeyCap>⏎</KeyCap> adds a line <KeyCap>⌘⏎</KeyCap> sends</>:<><KeyCap>⏎</KeyCap> send <KeyCap>⇧⏎</KeyCap> new line</>}
        </span>
        {stop}
        {sendable&&!disabled?send:null}
      </>}
    </div>}
    {onCall&&<CallRow call={call.face} mutedWords={call.mutedWords}/>}
  </div>;
}

'use client';
import {useEffect,useRef,useState} from 'react';
import {supabase} from '@/lib/supabase';
import {GAME_DATA_REFRESH_EVENT,SECTION_UPDATES_REFRESH_EVENT,gameRealtimeConnected} from './useGameTableSync';
import type {View} from './types';

const READABLE_SECTIONS=new Set<View>(['dashboard','stages','parties','votes','documents','actions','events','teacher']);
const UPDATE_TABLES=new Set(['formal_documents','game_votes','event_assignments','event_collaboration_invites','event_decisions','political_posts','game_parties','party_invitations','game_stages','party_documents','game_members']);
export function useSectionUpdates(gameId:string|undefined,userId:string|undefined,view:View,readOnly:boolean){
 const [counts,setCounts]=useState<Record<string,number>>({});
 // Ignore snapshots that started before a confirmed local read acknowledgement.
 const optimisticVersion=useRef(0);
 const lastRelevantMutationAt=useRef(0);
 const firstDashboardReadScope=useRef('');
 useEffect(()=>{
  setCounts({});
  optimisticVersion.current+=1;
  lastRelevantMutationAt.current=0;
  if(!gameId||!userId||readOnly)return;
  const scopedGameId=gameId;
  let live=true,running=false,queued=false,blocked=false,initialPending=true,needsVisibleRead=false;
  let lastFallbackAt=Date.now(),lastFocusAt=0,lastStartedAt=0,recoveryAfter=0;
  // FNV-1a avoids grouping sequential participant IDs into the same second.
  const userJitter=[...userId].reduce((hash,char)=>Math.imul(hash^char.charCodeAt(0),16777619)>>>0,2166136261)%9000;
  let pending:ReturnType<typeof setTimeout>|undefined;
  let poll:ReturnType<typeof setInterval>|null=null;
  function stopPolling(){if(poll!==null){clearInterval(poll);poll=null}}
  async function load(){
   if(!live||blocked)return;
   if(document.visibilityState!=='visible'){needsVisibleRead=true;return}
   // An older request may extend the backoff after this read was queued.
   if(Date.now()<recoveryAfter){schedule();return}
   if(running){queued=true;return}
   running=true;lastStartedAt=Date.now();
   const startedVersion=optimisticVersion.current;
   try{
    const r=await supabase.rpc('get_section_updates',{p_game_id:gameId});
    if(r.status===402){blocked=true;stopPolling()}
    if(r.error&&['PGRST003','57014'].includes(r.error.code))recoveryAfter=Date.now()+120000;
    else if(r.status>=500)recoveryAfter=Date.now()+90000;
    // A successful event-driven refresh already satisfies the safety poll.
    // Do not send another get_section_updates just because the old fallback
    // timer expired during active Realtime traffic.
    if(live&&!r.error&&r.data&&startedVersion===optimisticVersion.current){
     lastFallbackAt=Date.now();
     setCounts(r.data as Record<string,number>);
    }
   }catch{recoveryAfter=Date.now()+30000}
   finally{running=false;if(queued&&live){queued=false;schedule()}}
  }
  function schedule(userInitiated=false){
   if(!live||blocked||initialPending)return;
   if(pending!==undefined||document.visibilityState!=='visible'){
    if(document.visibilityState!=='visible')needsVisibleRead=true;
    return;
   }
   // Cold invalidation: stagger simultaneous classroom broadcasts as well as
   // the initial bootstrap. Inside the 15-second window, retain the cap.
   const now=Date.now();
   pending=setTimeout(()=>{pending=undefined;void load()},
    Math.max(userInitiated?250:250+userJitter,15000-(now-lastStartedAt),recoveryAfter-now));
  }
  const invalidated=(e:Event)=>{
   const detail=(e as CustomEvent<{gameId:string;table?:string}>).detail;
   if(detail?.gameId!==gameId||detail.table&&!UPDATE_TABLES.has(detail.table))return;
   if(e.type===GAME_DATA_REFRESH_EVENT)lastRelevantMutationAt.current=Date.now();
   // A local read already updates its own badge; no second unbounded RPC.
   schedule();
  };
  const focused=()=>{
   if(document.visibilityState!=='visible'){
    stopPolling();
    if(pending!==undefined){clearTimeout(pending);pending=undefined;needsVisibleRead=true}
    return;
   }
   startPolling();
   const now=Date.now(),recentlyFocused=now-lastFocusAt<60000;
   // A relevant hidden update overrides the ordinary focus guard once.
   if(recentlyFocused&&!needsVisibleRead)return;
   lastFocusAt=now;needsVisibleRead=false;
   schedule(!recentlyFocused&&lastStartedAt!==0);
  };
  // Spread initial counters across classroom clients.
  const initial=setTimeout(()=>{initialPending=false;void load()},600+userJitter);
  function startPolling(){
   if(!live||blocked||poll!==null||document.visibilityState!=='visible')return;
   poll=setInterval(()=>{
    if(document.visibilityState!=='visible')return;
    const now=Date.now();
    // The shared game WebSocket delivers invalidation events immediately.
    // Poll rarely while subscribed, retaining regular recovery offline.
    if(gameRealtimeConnected(scopedGameId)&&now-lastFallbackAt<300000)return;
    lastFallbackAt=now;schedule();
   },90000+userJitter);
  }
  startPolling();
  window.addEventListener(GAME_DATA_REFRESH_EVENT,invalidated);
  window.addEventListener(SECTION_UPDATES_REFRESH_EVENT,invalidated);
  window.addEventListener('focus',focused);
  document.addEventListener('visibilitychange',focused);
  return()=>{live=false;clearTimeout(initial);clearTimeout(pending);stopPolling();window.removeEventListener(GAME_DATA_REFRESH_EVENT,invalidated);window.removeEventListener(SECTION_UPDATES_REFRESH_EVENT,invalidated);window.removeEventListener('focus',focused);document.removeEventListener('visibilitychange',focused)};
 },[gameId,userId,readOnly]);
 useEffect(()=>{
  if(!gameId||!userId||readOnly||!READABLE_SECTIONS.has(view))return;
  let active=true,sent=false,firstVisibleAt:number|undefined;
  let timer:ReturnType<typeof setTimeout>|undefined;
  // Keep first dashboard acknowledgements spread across the classroom.
  const scope=gameId+':'+userId;
  const firstDashboard=view==='dashboard'&&firstDashboardReadScope.current!==scope;
  const acknowledgementDelay=firstDashboard
   ?5000+[...(userId+':dashboard-read')].reduce((h,c)=>
    Math.imul(h^c.charCodeAt(0),16777619)>>>0,2166136261)%12000
   :1500;
  async function acknowledge(){
   timer=undefined;
   const enteredAtMs=firstVisibleAt;
   if(!active||sent||enteredAtMs===undefined||document.visibilityState!=='visible')return;
   sent=true;
   if(firstDashboard)firstDashboardReadScope.current=scope;
   try{
    const result=await supabase.rpc('mark_section_read',{p_game_id:gameId,p_section:view,p_seen_at:new Date(enteredAtMs).toISOString()});
    if(!active||result.error)return;
    // A later notification must remain unread, including during a tab switch.
    if(lastRelevantMutationAt.current<=enteredAtMs){
     optimisticVersion.current+=1;
     setCounts(previous=>({...previous,[view]:0}));
    }
   }catch{/* A rejected acknowledgement leaves the badge unread. */}
  }
  function handleVisibility(){
   if(!active||sent)return;
   if(document.visibilityState!=='visible'){
    clearTimeout(timer);timer=undefined;return;
   }
   // Use the first moment the user could actually see this visit.
   firstVisibleAt??=Date.now();
   if(timer===undefined)timer=setTimeout(acknowledge,acknowledgementDelay);
  }
  handleVisibility();
  document.addEventListener('visibilitychange',handleVisibility);
  return()=>{
   active=false;clearTimeout(timer);
   document.removeEventListener('visibilitychange',handleVisibility);
  };
 },[gameId,userId,view,readOnly]);
 return counts;
}

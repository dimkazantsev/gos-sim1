'use client';
import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import type {ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {ArrowDown,AtSign,Check,Copy,Download,FileText,Mic,Minimize2,Paperclip,Pencil,Pin,PinOff,Reply,Search,Send,Square,Trash2,UserRound,Video,X} from 'lucide-react';
import {CHAT_MAX_FILE_BYTES,formatRecordingDuration} from './recordingMedia';
import {IconAction} from '../ui/IconAction';
import ChatChannelDropdown from './ChatChannelDropdown';
import ChatVoicePlayer from './ChatVoicePlayer';
import ChatVideoNote from './ChatVideoNote';
import {useDialog} from '../ui/useDialog';
import type {ReturnTypeRepublic} from './viewTypes';
import type {Message} from './types';
import {initials} from './constants';
import {PROCESS_TAGS} from './processTags';
import {chatHandles} from './chatHandles';
import {supabase} from '@/lib/supabase';
import {userError} from '@/lib/userError';
import {buildChatEntries,formatChatTime,isChatAttachment,matchChatMessage} from './chatUtils';
import {decodeChatAttachmentText} from './chatMediaTransport';
import {captureChatScroll,restoreChatScroll} from './chatScrollPosition';
import type {ChatScrollPosition} from './chatScrollPosition';

const FILE_ACCEPT='image/*,audio/*,video/*,.pdf,.doc,.docx,.txt,.xlsx,.ppt,.pptx';
const MAX_FILE_SIZE=CHAT_MAX_FILE_BYTES;
const COMPOSER_HEIGHT_STORAGE_KEY='gos-id.chat.composer-height.v1';
const EXPANDED_COMPOSER_HEIGHT_STORAGE_KEY='gos-id.chat.composer-height.expanded.v1';
function highlightChatText(value:string,search:string):ReactNode{
 const query=search.trim();if(!query)return value;
 const haystack=value.toLocaleLowerCase('ru-RU'),needle=query.toLocaleLowerCase('ru-RU');
 const chunks:ReactNode[]=[];let cursor=0,position=haystack.indexOf(needle);
 while(position!==-1){
  if(position>cursor)chunks.push(value.slice(cursor,position));
  chunks.push(<mark key={position} className="chatSearchMatch">{value.slice(position,position+needle.length)}</mark>);
  cursor=position+needle.length;position=haystack.indexOf(needle,cursor);
 }
 if(cursor<value.length)chunks.push(value.slice(cursor));
 return chunks.length?chunks:value;
}
function formatBytes(size:number){return size<1024*1024?Math.max(1,Math.round(size/1024))+' КБ':(size/1024/1024).toFixed(1)+' МБ';}
function visibleChatMedia(m:Message,now:number){
 return new Date(m.created_at).getTime()+30*24*60*60*1000>now;
}
function ChatAttachment({message:m,onRefresh}:{message:Message;onRefresh?:(messageId:string,path:string)=>Promise<string|null>}){
 const fileName=decodeChatAttachmentText(m.text||'').fileName;
 if(!m.url)return <div className="chatAttachmentUnavailable">
  <span>Не удалось открыть вложение</span>
  {m.storage_path&&onRefresh&&<button type="button" onClick={()=>void onRefresh(m.id,m.storage_path!)}>Обновить ссылку</button>}
 </div>;
 if(m.kind==='audio'||m.mime_type?.startsWith('audio/'))return <ChatVoicePlayer src={m.url} messageId={m.id} durationHint={m.voice_meta?.duration} waveform={m.voice_meta?.waveform} fileName={fileName||'Голосовое сообщение'} onRefresh={m.storage_path&&onRefresh?()=>onRefresh(m.id,m.storage_path!):undefined} />;
 if(m.kind==='video'||m.mime_type?.startsWith('video/'))return <ChatVideoNote src={m.url}/>;
 if(m.mime_type?.startsWith('image/')){
  return <a className="chatPhoto" href={m.url} target="_blank" rel="noopener noreferrer" aria-label="Открыть изображение в новой вкладке"><img src={m.url} alt={fileName||'Изображение из чата'} loading="lazy"/></a>;
 }
 return <a className="chatDocument" href={m.url} target="_blank" rel="noopener noreferrer">
  <span className="chatDocumentIcon"><FileText aria-hidden="true"/></span>
  <span className="chatDocumentName"><b>{fileName||'Вложенный документ'}</b><small>{m.mime_type?.includes('pdf')?'PDF':m.mime_type?.includes('word')?'Документ':m.mime_type?.includes('spreadsheet')?'Таблица':'Файл'} · Открыть</small></span>
  <span className="chatDocumentArrow" aria-hidden="true">↗</span>
 </a>;
}

export default function ChatPanel({g,draft:text,onDraftChange:setText,previewChannelOpen=false,previewPinsOpen=false,onOpenMember,readOnly=false,expandOnOpen=false}:{g:ReturnTypeRepublic;draft:string;onDraftChange:(next:string)=>void;previewChannelOpen?:boolean;previewPinsOpen?:boolean;onOpenMember?:(userId:string)=>void;readOnly?:boolean;expandOnOpen?:boolean}){
 const {channels,channelId,setChannelId,messages,chatPins:allPins,pinnedMessages:allPinnedMessages,setChatPin,editChatMessage,refreshChatMediaUrl,chatLoading,hasOlderChatMessages,olderChatLoading,loadOlderChatMessages,names,recording,recordingPreview,recordingSaving,chatMediaError,chatMediaPhase,recordingStartedAt,recordingStream,discardRecording,sendRecordingPreview,setChatOpen,sendText,sendChatFile,toggleRecording,me,teacher,chatOverview,setChatChannelPinned}=g;
 useEffect(()=>{setSelectedMessages([]);setProcessTagsOpen(false);setEditingMessageId(null);setEditValue('');setReplyingTo(null)},[channelId]);
  const socialChannelsReady=g.channels.some(c=>c.kind==='public'&&c.name==='Публичная политика')&&g.channels.some(c=>c.kind==='public'&&c.name==='Вне игры');
 useEffect(()=>{
  if(!g.game?.id||!g.chatDirectoryLoaded||socialChannelsReady)return;
  let live=true;
  void supabase.rpc('ensure_social_channels',{p_game_id:g.game.id}).then(r=>{
   if(!live)return;
   if(r.error)g.setError(r.error.message);
   else void g.refreshChatDirectory();
  });
  return()=>{live=false};
 },[g.game?.id,g.chatDirectoryLoaded,socialChannelsReady]);
 const [sending,setSending]=useState(false);
 const [retentionClock,setRetentionClock]=useState(()=>Date.now());
 useEffect(()=>{
  // Wake only when a currently loaded message actually reaches the existing 30-day boundary.
  let deadline=Infinity;
  for(const rows of [messages,allPinnedMessages])for(const m of rows){
   if(m.channel_id!==channelId)continue;
   const expiry=Date.parse(m.created_at)+30*24*60*60*1000;
   if(expiry>retentionClock&&expiry<deadline)deadline=expiry;
  }
  if(!Number.isFinite(deadline))return;
  let timer=0;
  const schedule=()=>{
   window.clearTimeout(timer);
   const now=Date.now(),remaining=deadline-now;
   if(remaining<=0){setRetentionClock(now);return}
   // Thirty days exceed the browser's maximum delay; rearm without a render.
   timer=window.setTimeout(schedule,Math.min(remaining,2147483647));
  };
  const resume=()=>{if(document.visibilityState==='visible')schedule()};
  schedule();
  document.addEventListener('visibilitychange',resume);
  return()=>{window.clearTimeout(timer);document.removeEventListener('visibilitychange',resume)};
 },[messages,allPinnedMessages,channelId,retentionClock]);
 const [uploading,setUploading]=useState(false);
 const [pendingFile,setPendingFile]=useState<{file:File;gameId:string;channelId:string;userId:string}|null>(null);
 const [recordElapsed,setRecordElapsed]=useState(0);
 const [overlay,setOverlay]=useState(false);
 const [phonePortal,setPhonePortal]=useState(false);
 const [expanded,setExpanded]=useState(expandOnOpen);
 const [processTagsOpen,setProcessTagsOpen]=useState(false);
 useEffect(()=>{
  if(!expanded)return;
  const phone=window.matchMedia('(max-width:760px)');
  const collapse=()=>{if(phone.matches)changeExpanded(false)};
  phone.addEventListener('change',collapse);collapse();
  return()=>phone.removeEventListener('change',collapse);
 },[expanded]);
 const [searchOpen,setSearchOpen]=useState(false);
 const [pinsOpen,setPinsOpen]=useState(previewPinsOpen);
 const [pinBusy,setPinBusy]=useState<string|null>(null);
 const [editingMessageId,setEditingMessageId]=useState<string|null>(null);
 const [editValue,setEditValue]=useState('');
 const [replyingTo,setReplyingTo]=useState<Message|null>(null);
 const [editBusy,setEditBusy]=useState(false);
 const [selectedMessages,setSelectedMessages]=useState<string[]>([]);
 const [deletingMessages,setDeletingMessages]=useState(false);
 // A genuine mouse right-click enters bulk selection. Touch long-press stays native for text copying.
 const rightClickPending=useRef<string|null>(null);
 const [search,setSearch]=useState('');
 const [onlyFiles,setOnlyFiles]=useState(false);
 const [attachOpen,setAttachOpen]=useState(false);
 const [jumpVisible,setJumpVisible]=useState(false);
 const [localError,setLocalError]=useState('');
 const list=useRef<HTMLDivElement>(null);
 const restoreHistoryScroll=useRef<{channel:string;height:number;top:number;oldest:string;created:string}|null>(null);
 const modeScrollRestore=useRef<ChatScrollPosition|null>(null);
 const suppressModeScroll=useRef(false);
 const composer=useRef<HTMLTextAreaElement>(null);
 const manualComposerHeight=useRef<number|null>(null);
 const composerHeightMode=useRef<'compact'|'expanded'|null>(null);
 const composerDrag=useRef<{y:number;height:number}|null>(null);
 const draftRef=useRef(text);draftRef.current=text;
 const liveCamera=useRef<HTMLVideoElement>(null);
 const mediaHoldTimer=useRef<ReturnType<typeof setTimeout>|null>(null);
 const mediaHold=useRef<{kind:'audio'|'video';started:boolean;released:boolean}|null>(null);
 const heldClickUntil=useRef(0);
 const autoSendHold=useRef(false);
 const searchInput=useRef<HTMLInputElement>(null);
 const attachmentButton=useRef<HTMLButtonElement>(null);
 const uploadInput=useRef<HTMLInputElement>(null);
 const attachWrap=useRef<HTMLDivElement>(null);
 const previousFocus=useRef<HTMLElement|null>(null);
 const follow=useRef(true);
 const lastChannel=useRef(channelId);
 const pendingSend=useRef(false);
 const panel=useDialog(overlay||expanded,()=>{if(expanded)changeExpanded(false);else setChatOpen(false)});
 const channel=channels.find(c=>c.id===channelId);
 const readyFile=pendingFile?.channelId===channelId&&pendingFile.gameId===g.game?.id&&pendingFile.userId===me?.user_id?pendingFile:null;
 useEffect(()=>setPendingFile(null),[channelId,g.game?.id,me?.user_id]);
 const showProcessTags=channel?.kind==='public'&&channel.name!=='Вне игры';
 const chatPins=useMemo(()=>allPins.filter(p=>p.channel_id===channelId),[allPins,channelId]);
 const pinnedMessages=useMemo(()=>allPinnedMessages.filter(m=>m.channel_id===channelId&&visibleChatMedia(m,retentionClock)),[allPinnedMessages,channelId,retentionClock]);
 const channelMessages=useMemo(()=>messages.filter(m=>m.channel_id===channelId&&visibleChatMedia(m,retentionClock)),[messages,channelId,retentionClock]);
 const filtered=useMemo(()=>channelMessages.filter(m=>matchChatMessage(m,search,names[m.author_id]||'Система',onlyFiles)),[channelMessages,search,names,onlyFiles]);
 const entries=useMemo(()=>buildChatEntries(filtered,me?.user_id||''),[filtered,me?.user_id]);
 const hasFilter=!!search.trim()||onlyFiles;
 // Search applies to loaded messages; history reads remain explicit.
 const canLoadHistory=hasOlderChatMessages&&!hasFilter;
 const handles=useMemo(()=>chatHandles(g.members).filter(x=>x.member.user_id!==me?.user_id),[g.members,me?.user_id]);
 const composerText=editingMessageId===null?text:editValue;
 function setComposerText(next:string){if(editingMessageId===null)setText(next);else setEditValue(next)}
 const mentionMatch=composerText.match(/(?:^|\s)@([а-яёa-z0-9_-]*)$/i);
 const mentionQuery=(mentionMatch?.[1]||'').toLocaleLowerCase('ru-RU');
 const mentionSuggestions=mentionMatch?handles.filter(x=>x.handle.startsWith(mentionQuery)||x.aliases.some(a=>a.startsWith(mentionQuery))).slice(0,8):[];
 const peopleResults=search.trim().length>0?handles.filter(x=>{
  const q=search.trim().toLocaleLowerCase('ru-RU');
  return x.member.full_name.toLocaleLowerCase('ru-RU').includes(q)||x.handle.includes(q)||x.aliases.some(a=>a.includes(q));
 }).slice(0,8):[];
 function insertMention(userId:string){
  const person=handles.find(x=>x.member.user_id===userId);if(!person||!mentionMatch)return;
  const surname=person.member.full_name.trim().split(/\s+/)[0]||person.surname;
  const duplicateSurname=handles.filter(x=>(x.member.full_name.trim().split(/\s+/)[0]||'').toLocaleLowerCase('ru-RU')===surname.toLocaleLowerCase('ru-RU')).length>1;
  const mentionLabel=duplicateSurname?person.handle:surname;
  const prefix=composerText.slice(0,composerText.length-mentionMatch[0].length)+(mentionMatch[0].startsWith(' ')?' ':'');
  setComposerText(prefix+'@'+mentionLabel+' ');requestAnimationFrame(()=>composer.current?.focus());
 }
 function replyExcerpt(message:Message){
  if(message.kind==='audio')return 'Голосовое сообщение';
  if(message.kind==='video')return 'Видеосообщение';
  if(message.kind==='file')return 'Прикреплённый файл';
  return (message.text||'Сообщение').trim().slice(0,160)||'Сообщение';
 }
 function startReply(message:Message){
  if(readOnly||selectedMessages.length||sending||uploading||editBusy||recording||recordingPreview||recordingSaving)return;
  setEditingMessageId(null);setEditValue('');setReplyingTo(message);setLocalError('');
  setAttachOpen(false);setProcessTagsOpen(false);
  const person=handles.find(h=>h.member.user_id===message.author_id);
  if(person){
   const surname=person.member.full_name.trim().split(/\s+/)[0]||person.surname;
   const same=handles.filter(h=>h.member.full_name.trim().split(/\s+/)[0].toLocaleLowerCase('ru-RU')===surname.toLocaleLowerCase('ru-RU')).length;
   const mention='@'+(same>1?person.handle:surname);
   const existing=draftRef.current;
   if(!existing.toLocaleLowerCase('ru-RU').includes(mention.toLocaleLowerCase('ru-RU')))
    setText(mention+' '+existing);
  }
  requestAnimationFrame(()=>composer.current?.focus());
 }
 function jumpToChatMessage(messageId:string){
  const target=Array.from(list.current?.querySelectorAll<HTMLElement>('[data-message-id]')||[])
   .find(node=>node.dataset.messageId===messageId);
  if(!target){setLocalError('Исходное сообщение не загружено. При необходимости откройте более ранние сообщения.');return}
  target.scrollIntoView({behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth',block:'center'});
 }
 function mentionedUsers(value:string){
  const tokens=[...value.matchAll(/@([\p{L}\d_-]+)/gu)].map(m=>m[1].toLocaleLowerCase('ru-RU'));
  return [...new Set(handles.filter(x=>tokens.some(token=>x.handle===token||x.aliases.includes(token))).map(x=>x.member.user_id))];
 }
 async function openPersonChat(userId:string){
  if(!g.game||sending)return;setSending(true);setLocalError('');
  try{const r=await supabase.rpc('open_direct_conversation',{p_game:g.game.id,p_recipient:userId});
   if(r.error){setLocalError(userError(r.error));return}
   const target=r.data as string;await g.refreshChatDirectory();setChannelId(target);setSearch('');setSearchOpen(false);setOnlyFiles(false);
   requestAnimationFrame(()=>composer.current?.focus());
  }catch(e){setLocalError(userError(e))}finally{setSending(false)}
 }
 function beginHold(kind:'audio'|'video'){
  if(mediaHoldTimer.current)clearTimeout(mediaHoldTimer.current);
  const hold={kind,started:false,released:false};
  mediaHold.current=hold;
  mediaHoldTimer.current=setTimeout(()=>{
   if(mediaHold.current!==hold||hold.released)return;
   hold.started=true;autoSendHold.current=true;heldClickUntil.current=Date.now()+1500;
   void toggleRecording(kind).then(()=>{
    if(hold.released)void toggleRecording(kind);
   });
  },320);
 }
 function releaseHold(){
  const hold=mediaHold.current;if(!hold)return;
  hold.released=true;
  if(mediaHoldTimer.current)clearTimeout(mediaHoldTimer.current);
  mediaHoldTimer.current=null;mediaHold.current=null;
  if(hold.started){heldClickUntil.current=Date.now()+1200;if(recording===hold.kind)void toggleRecording(hold.kind)}
 }
 function cancelHold(){
  const hold=mediaHold.current;if(mediaHoldTimer.current)clearTimeout(mediaHoldTimer.current);
  mediaHoldTimer.current=null;mediaHold.current=null;
  if(hold?.started){autoSendHold.current=false;discardRecording()}
 }
 useEffect(()=>{
  if(!recordingPreview||!autoSendHold.current)return;
  autoSendHold.current=false;
  void sendRecordingPreview();
 },[recordingPreview?.url]);
 useEffect(()=>()=>{if(mediaHoldTimer.current)clearTimeout(mediaHoldTimer.current)},[]);

 useEffect(()=>{
  const media=window.matchMedia('(max-width:1099px)');
  const phone=window.matchMedia('(max-width:900px)');
  const update=()=>{setOverlay(media.matches&&!phone.matches);setPhonePortal(phone.matches)};
  update();
  media.addEventListener('change',update);phone.addEventListener('change',update);
  previousFocus.current=document.activeElement instanceof HTMLElement?document.activeElement:null;
  return()=>{media.removeEventListener('change',update);phone.removeEventListener('change',update);previousFocus.current?.isConnected&&previousFocus.current.focus()};
 },[]);
 useLayoutEffect(()=>{
  if(channelId!==lastChannel.current){
   lastChannel.current=channelId;restoreHistoryScroll.current=null;follow.current=true;
   setSearch('');setOnlyFiles(false);setSearchOpen(false);setAttachOpen(false);setPinsOpen(false);
   setLocalError('');setJumpVisible(false);
  }
 },[channelId]);
 // Commit-phase scroll, before painting: opening a channel shows its newest
 // loaded message. A user reading older history is never dragged away.
 useLayoutEffect(()=>{
  const el=list.current;
  if(el&&!hasFilter&&follow.current&&!modeScrollRestore.current&&!restoreHistoryScroll.current){
   el.scrollTop=el.scrollHeight;setJumpVisible(false);
  }
 },[messages,channelId,hasFilter,chatLoading]);
 // Switching between compact and expanded chat reflows every wrapped line.
 // Capture the visible message before React moves the portal, then restore it
 // using its new geometry (or keep the very bottom pinned).
 useLayoutEffect(()=>{
  const el=list.current;if(!el)return;
  const saved=modeScrollRestore.current;
  if(saved){
   restoreChatScroll(el,saved);
   follow.current=saved.atBottom;
   setJumpVisible(!saved.atBottom&&!hasFilter&&channelMessages.length>0);
   modeScrollRestore.current=null;
  }else if(follow.current&&!hasFilter)el.scrollTop=el.scrollHeight;
  const frame=window.requestAnimationFrame(()=>{
   if(list.current!==el)return;
   if(saved)restoreChatScroll(el,saved);
   else if(follow.current&&!hasFilter)el.scrollTop=el.scrollHeight;
   suppressModeScroll.current=false;
  });
  return()=>window.cancelAnimationFrame(frame);
 },[expanded]);
 // One local observer while visible, coalesced to one animation frame. Covers
 // keyboard/composer resizing without polling or additional Supabase traffic.
 useEffect(()=>{
  const el=list.current;
  if(!el||typeof ResizeObserver==='undefined')return;
  let frame=0;
  const observer=new ResizeObserver(()=>{
   if(frame)return;
   frame=window.requestAnimationFrame(()=>{
    frame=0;
    if(list.current===el&&follow.current&&!hasFilter&&!modeScrollRestore.current)
     el.scrollTop=el.scrollHeight;
   });
  });
  observer.observe(el);
  return()=>{observer.disconnect();if(frame)window.cancelAnimationFrame(frame)};
 },[expanded,channelId,hasFilter]);
 useLayoutEffect(()=>{
  const anchor=restoreHistoryScroll.current,el=list.current;
  if(!anchor||!el||anchor.channel!==channelId)return;
  const addedOlder=messages.some(m=>m.channel_id===channelId&&
   (m.created_at<anchor.created||(m.created_at===anchor.created&&m.id<anchor.oldest)));
  if(!addedOlder)return;
  el.scrollTop=anchor.top+el.scrollHeight-anchor.height;
  restoreHistoryScroll.current=null;
 },[messages,channelId]);
 async function loadEarlierHistory(){
  if(!canLoadHistory||olderChatLoading||!channelId)return;
  const el=list.current,oldest=channelMessages[0];
  if(el&&oldest)restoreHistoryScroll.current={
   channel:channelId,height:el.scrollHeight,top:el.scrollTop,
   oldest:oldest.id,created:oldest.created_at
  };
  follow.current=false;setJumpVisible(false);
  const loaded=await loadOlderChatMessages();
  if(!loaded)restoreHistoryScroll.current=null;
 }
 function maxComposerHeight(){
  const viewportHeight=window.visualViewport?.height||window.innerHeight;
  const chatHeight=panel.current?.clientHeight||viewportHeight;
  // Reserve space for the header, messages and send toolbar.
  return Math.max(44,Math.min(520,Math.floor(viewportHeight*.6),Math.floor(chatHeight*.58),chatHeight-210));
 }
 function sizeComposer(){
  const node=composer.current;if(!node)return;
  if(manualComposerHeight.current!==null){
   node.style.height=Math.min(maxComposerHeight(),Math.max(44,manualComposerHeight.current))+'px';
   return;
  }
  // Keep the original compact auto-height until the user drags the border.
  const available=window.visualViewport?.height||window.innerHeight;
  node.style.height='44px';
  const cap=Math.max(44,Math.min(136,Math.floor(available*.28)));
  node.style.height=Math.min(cap,Math.max(44,node.scrollHeight))+'px';
 }
 function composerHeightStorageKey(){return expanded?EXPANDED_COMPOSER_HEIGHT_STORAGE_KEY:COMPOSER_HEIGHT_STORAGE_KEY}
 function saveComposerHeight(){
  const height=manualComposerHeight.current;
  if(height===null)return;
  try{window.localStorage.setItem(composerHeightStorageKey(),String(Math.round(height)))}catch{/* Keep the active size if storage is unavailable. */}
 }
 useLayoutEffect(()=>{
  const mode=expanded?'expanded':'compact';
  if(composerHeightMode.current!==mode){
   composerHeightMode.current=mode;
   manualComposerHeight.current=null;
   try{
    const stored=window.localStorage.getItem(composerHeightStorageKey());
    if(stored!==null){
     const height=Number(stored);
     if(Number.isFinite(height)&&height>=44&&height<=520)manualComposerHeight.current=height;
    }
   }catch{/* Fall back to automatic height when local storage is disabled. */}
  }
  sizeComposer();
 },[text,editValue,editingMessageId,readyFile,expanded]);
 useEffect(()=>{if(searchOpen)searchInput.current?.focus()},[searchOpen]);
 useEffect(()=>{
  if(!recordingStartedAt){setRecordElapsed(0);return}
  const update=()=>setRecordElapsed(Math.floor((Date.now()-recordingStartedAt)/1000));
  update();const timer=window.setInterval(update,1000);return()=>window.clearInterval(timer);
 },[recordingStartedAt]);
 useEffect(()=>{
  const video=liveCamera.current;
  if(!video||recording!=='video'||!recordingStream)return;
  video.srcObject=recordingStream;void video.play().catch(()=>{});
  return()=>{video.pause();video.srcObject=null};
 },[recording,recordingStream]);
 useEffect(()=>{
  if(!attachOpen)return;
  const click=(event:PointerEvent)=>{if(attachWrap.current&&!attachWrap.current.contains(event.target as Node))setAttachOpen(false)};
  document.addEventListener('pointerdown',click);
  return()=>document.removeEventListener('pointerdown',click);
 },[attachOpen]);
 useEffect(()=>{
  const node=panel.current;
  if(!node)return;
  const viewport=window.visualViewport;
  const mobile=window.matchMedia('(max-width:900px)');
  const tablet=window.matchMedia('(min-width:901px) and (max-width:1099px)');
  let frame=0;
  let focusTimer:number|null=null;
  const align=()=>{
   if(!mobile.matches&&!tablet.matches){
    node.style.removeProperty('height');node.style.removeProperty('top');node.style.removeProperty('bottom');return;
   }
   // Closing the Android keyboard does not always immediately restore visualViewport.
   // Once no text field is focused, discard the old inline keyboard geometry and
   // let the CSS bottom-anchored 100dvh chat fill the browser's available area.
   const active=document.activeElement;
   const isEditing=!!active&&node.contains(active)&&active.matches('input,textarea,[contenteditable="true"]');
   if(mobile.matches&&!isEditing){
    node.style.removeProperty('height');node.style.removeProperty('top');node.style.removeProperty('bottom');
    sizeComposer();return;
   }
   const mediumTablet=mobile.matches&&window.matchMedia('(min-width:761px) and (max-width:900px)').matches;
   const headerHeight=mediumTablet?(document.querySelector<HTMLElement>('.simTop')?.getBoundingClientRect().height||0):0;
   // The visible viewport shrinks above the Android/iOS keyboard; the fixed
   // composer must follow it, not the dock or a stale 100dvh calculation.
   const height=viewport?viewport.height-headerHeight:window.innerHeight-headerHeight;
   const top=viewport?.offsetTop??0;
   const priority='important';
   node.style.setProperty('height',Math.max(0,height)+'px',priority);
   node.style.setProperty('top',(top+headerHeight)+'px',priority);
   if(mobile.matches)node.style.setProperty('bottom','auto',priority);else node.style.removeProperty('bottom');
   sizeComposer();
  };
  // Coalesce keyboard-animation resize/scroll events into one layout update per frame.
  const schedule=()=>{if(frame)return;frame=window.requestAnimationFrame(()=>{frame=0;align()})};
  // Some Android keyboards finish closing after focusout, without a window resize.
  // One follow-up measurement handles that transition; no polling is needed.
  const onFocus=()=>{
   schedule();
   if(focusTimer!==null)window.clearTimeout(focusTimer);
   focusTimer=window.setTimeout(()=>{focusTimer=null;schedule()},350);
  };
  align();
  viewport?.addEventListener('resize',schedule);viewport?.addEventListener('scroll',schedule);
  window.addEventListener('resize',schedule);window.addEventListener('orientationchange',schedule);
  window.addEventListener('pageshow',schedule);
  document.addEventListener('visibilitychange',schedule);
  document.addEventListener('focusin',onFocus);document.addEventListener('focusout',onFocus);
  mobile.addEventListener('change',schedule);tablet.addEventListener('change',schedule);
  return()=>{
   viewport?.removeEventListener('resize',schedule);viewport?.removeEventListener('scroll',schedule);
   window.removeEventListener('resize',schedule);window.removeEventListener('orientationchange',schedule);
   window.removeEventListener('pageshow',schedule);
   document.removeEventListener('visibilitychange',schedule);
   document.removeEventListener('focusin',onFocus);document.removeEventListener('focusout',onFocus);
   mobile.removeEventListener('change',schedule);tablet.removeEventListener('change',schedule);
   if(frame)window.cancelAnimationFrame(frame);
   if(focusTimer!==null)window.clearTimeout(focusTimer);
   node.style.removeProperty('height');node.style.removeProperty('top');node.style.removeProperty('bottom');
  };
 },[expanded,overlay,phonePortal]);
 function changeExpanded(next:boolean){
  if(next===expanded)return;
  const el=list.current;
  modeScrollRestore.current=el?captureChatScroll(el,follow.current):null;
  suppressModeScroll.current=true;
  setExpanded(next);
 }
 useEffect(()=>{if(expandOnOpen)changeExpanded(true)},[expandOnOpen]);
 const scrollToLatest=()=>{if(list.current){list.current.scrollTop=list.current.scrollHeight;follow.current=true;setJumpVisible(false)}};
 async function send(){
  if(editingMessageId){await saveEditing();return}
  const attachment=readyFile;
  if(replyingTo&&attachment){setLocalError('Для ответа с цитированием сначала уберите вложение или отмените ответ.');return}
  if(pendingSend.current||sending||uploading||chatLoading||(!text.trim()&&!attachment)||!channelId)return;
  const sentText=text,fromChannel=channelId,replyTarget=replyingTo;
  pendingSend.current=true;setSending(true);setLocalError('');
  if(attachment)setUploading(true);
  try{
   const ok=attachment
    ?await sendChatFile(attachment.file,sentText)
    :await sendText(sentText,fromChannel,mentionedUsers(sentText),replyTarget?.id);
   if(ok){
    if(lastChannel.current===fromChannel){
     if(draftRef.current===sentText)setText('');
     if(replyTarget)setReplyingTo(current=>current?.id===replyTarget.id?null:current);
     if(attachment)setPendingFile(current=>current?.file===attachment.file?null:current);
    }
    follow.current=true;requestAnimationFrame(scrollToLatest);
   }else if(attachment)setLocalError('Не удалось отправить вложение. Файл и текст сохранены для повторной отправки.');
   else setLocalError('Нет подтверждения отправки. Сообщение могло сохраниться — проверьте историю перед повторной отправкой.');
  }catch{setLocalError('Сообщение не отправлено. Повторите попытку.')}
  finally{
   pendingSend.current=false;setSending(false);setUploading(false);
   // Avoid reopening the iOS keyboard after tapping Send.
   if(!window.matchMedia('(max-width:900px)').matches&&!overlay)composer.current?.focus();
  }
 }
 function stageAttachment(file:File){
  if(!channelId||!g.game?.id||!me?.user_id||uploading||sending||recordingSaving)return;
  if(file.size>MAX_FILE_SIZE){setLocalError('Файл превышает 25 МБ. Выберите файл меньшего размера.');return}
  setLocalError('');setAttachOpen(false);
  setPendingFile({file,gameId:g.game.id,channelId,userId:me.user_id});
  if(uploadInput.current)uploadInput.current.value='';
 }
 function canEditMessage(m:Message){return !readOnly&&m.kind==='text'&&m.author_id===me?.user_id}
 function startEditing(m:Message){
  if(!canEditMessage(m)||editBusy||sending||uploading||recording||recordingPreview||recordingSaving)return;
  setReplyingTo(null);setEditingMessageId(m.id);setEditValue(m.text||'');setLocalError('');
  setAttachOpen(false);setProcessTagsOpen(false);
  requestAnimationFrame(()=>{
   const node=composer.current;if(!node)return;
   node.focus();node.setSelectionRange(node.value.length,node.value.length);
  });
 }
 function cancelEditing(){if(editBusy)return;setEditingMessageId(null);setEditValue('')}
 async function saveEditing(){
  if(!editingMessageId||editBusy)return;
  const current=messages.find(m=>m.id===editingMessageId&&m.channel_id===channelId);
  if(!current||!canEditMessage(current)){cancelEditing();return}
  const value=editValue.trim();
  if(!value||value.length>20000){setLocalError('Текст сообщения должен содержать от 1 до 20000 символов.');return}
  if(value===current.text?.trim()){cancelEditing();return}
  setEditBusy(true);setLocalError('');
  try{
   const ok=await editChatMessage(current.id,value,mentionedUsers(value));
   if(ok){setEditingMessageId(null);setEditValue('')}
   else setLocalError('Не удалось подтвердить редактирование. Проверьте сообщение перед повторной попыткой.');
  }catch{setLocalError('Не удалось изменить сообщение.')}
  finally{setEditBusy(false)}
 }
 async function copyChatMessage(m:Message){
  const value=m.kind==='text'||m.kind==='system'?m.text||'':decodeChatAttachmentText(m.text||'').caption;
  if(!value)return;
  try{await navigator.clipboard.writeText(value)}
  catch{setLocalError('Не удалось скопировать сообщение. Проверьте разрешения браузера.')}
 }
 async function togglePin(m:Message){
  if(pinBusy)return;
  const pinned=chatPins.some(p=>p.message_id===m.id);
  const existing=chatPins.find(p=>p.message_id===m.id);
  if(pinned&&existing?.pinned_by!==me?.user_id&&!teacher)return;
  setPinBusy(m.id);setLocalError('');
  try{if(!await setChatPin(m.id,!pinned))setLocalError('Не удалось изменить закрепление. Проверьте права или лимит канала.')}
  catch{setLocalError('Не удалось изменить закрепление. Попробуйте ещё раз.')}
  finally{setPinBusy(null)}
 }
 function canDeleteMessage(m:Message){return !!teacher||m.author_id===me?.user_id}
 function toggleMessageSelection(m:Message){
  if(!canDeleteMessage(m))return;
  setSelectedMessages(current=>current.includes(m.id)?current.filter(id=>id!==m.id):[...current,m.id]);
 }
 async function deleteSelectedMessages(){
  if(!selectedMessages.length||deletingMessages)return;
  setDeletingMessages(true);setLocalError('');
  try{
   const r=await supabase.rpc('delete_chat_messages',{p_message_ids:selectedMessages});
   if(r.error){setLocalError(userError(r.error));return}
   setSelectedMessages([]);
   await g.refresh({chatHistory:true});
  }catch(e){setLocalError(userError(e))}
  finally{setDeletingMessages(false)}
 }
 function showPinnedMessage(m:Message){
  setPinsOpen(false);
  resetSearch();
  requestAnimationFrame(()=>{
   const node=list.current?.querySelector<HTMLElement>('[data-message-id="'+CSS.escape(m.id)+'"]');
   if(node){follow.current=false;setJumpVisible(true);node.scrollIntoView({block:'center',behavior:'smooth'});}
   else{setPinsOpen(true);setLocalError('Сообщение находится вне загруженной истории. Материал доступен в закреплениях.')}
  });
 }
 function resetSearch(){setSearch('');setOnlyFiles(false);setSearchOpen(false);follow.current=true;requestAnimationFrame(scrollToLatest)}
 const chatView=<aside id="game-chat" ref={panel} tabIndex={-1} className={'simChat gsChatV2'+(expanded?' chatExpanded':'')} role={overlay||expanded?'dialog':'region'} aria-modal={overlay||expanded?true:undefined} aria-label="Командный чат" onKeyDown={e=>{if(e.key==='Escape'){
  if(editingMessageId){e.stopPropagation();cancelEditing()}
  else if(attachOpen){e.stopPropagation();setAttachOpen(false);attachmentButton.current?.focus()}
  else if(searchOpen){e.stopPropagation();resetSearch()}
  else{e.stopPropagation();if(expanded)changeExpanded(false);else setChatOpen(false)}
 }}}>
  <header className="chatTop">
   <button type="button" className="chatHeadIcon chatExpandTrigger" onClick={()=>changeExpanded(!expanded)} aria-label={expanded?'Свернуть чат':'Развернуть чат'} title={expanded?'Свернуть чат':'Развернуть чат'} aria-pressed={expanded}><MessageIcon/></button>
   <span className="chatHeadIcon chatPhoneHeadIcon" aria-hidden="true"><MessageIcon/></span>
   <ChatChannelDropdown channels={channels} value={channelId} onChange={setChannelId} overview={chatOverview} onPin={setChatChannelPinned} initialOpen={previewChannelOpen} expanded={expanded}/>
   {expanded&&<div className="chatExpandedTitle"><b>{channel?.name||'Общение'}</b><small>Общение</small></div>}
   <button type="button" className={'chatIconButton chatSearchToggle '+(searchOpen?'active':'')} onClick={()=>searchOpen?resetSearch():setSearchOpen(true)} aria-label={searchOpen?'Закрыть поиск':'Поиск в чате'} aria-pressed={searchOpen} title="Поиск"><Search aria-hidden="true"/></button>
   {expanded&&<button type="button" className="chatIconButton" onClick={()=>changeExpanded(false)} aria-label="Свернуть чат" title="Свернуть чат"><Minimize2 aria-hidden="true"/></button>}
   <IconAction onClick={()=>setChatOpen(false)} label="Закрыть чат"/>
  </header>
  {selectedMessages.length>0&&<div className="chatSelectionBar" role="toolbar" aria-label="Выбранные сообщения">
   <button type="button" className="chatSelectionCancel" onClick={()=>setSelectedMessages([])} aria-label="Снять выделение"><X size={18} aria-hidden="true"/></button>
   <b>{selectedMessages.length}</b><span>Выбрано</span>
   <button type="button" className="chatSelectionDelete" disabled={deletingMessages} onClick={()=>void deleteSelectedMessages()} aria-label="Удалить выбранные сообщения"><Trash2 size={18} aria-hidden="true"/><span>{deletingMessages?'Удаление…':'Удалить'}</span></button>
  </div>}
  {chatPins.length>0&&<div className="chatPinnedWrap">
   <button type="button" className="chatPinnedToggle" aria-expanded={pinsOpen} aria-controls="chat-pinned-list" onClick={()=>setPinsOpen(v=>!v)}>
    <Pin size={16} aria-hidden="true"/><span>Закреплено</span><b>{chatPins.length}</b><span className="chatPinnedPreview">{pinnedMessages[0]?.text||'Материалы канала'}</span>
   </button>
   {pinsOpen&&<div id="chat-pinned-list" className="chatPinnedList" aria-label="Закреплённые материалы">
    {chatPins.map(pin=>{
     const item=pinnedMessages.find(m=>m.id===pin.message_id);
     const removable=pin.pinned_by===me?.user_id||teacher;
     return <div className="chatPinnedItem" key={pin.id}>
      {item?<><div className="chatPinnedItemHead">
       <button type="button" className="chatPinnedJump" onClick={()=>showPinnedMessage(item)} title="Перейти к сообщению"><Pin size={14} aria-hidden="true"/>{item.text|| (item.kind==='audio'?'Аудиосообщение':item.kind==='video'?'Видеосообщение':'Файл')}</button>
       {removable&&<button type="button" className="chatUnpin" disabled={pinBusy===item.id} aria-label="Открепить сообщение" onClick={()=>void togglePin(item)}><PinOff size={15} aria-hidden="true"/></button>}
      </div>{isChatAttachment(item)&&<div className="chatPinnedMedia"><ChatAttachment message={item} onRefresh={refreshChatMediaUrl}/></div>}</>:
      <span className="chatMissingFile">Материал недоступен</span>}
     </div>;
    })}
   </div>}
  </div>}
  {searchOpen&&<div className="chatSearchArea">
   <div className="chatSearchBar">
    <div className="chatSearchField"><Search size={18} aria-hidden="true"/><input ref={searchInput} value={search} onChange={e=>setSearch(e.target.value)} aria-label="Поиск сообщений или человека" placeholder="Сообщение, имя или фамилия…" type="search"/></div>
    <button type="button" className={'chatFilesFilter '+(onlyFiles?'active':'')} aria-pressed={onlyFiles} onClick={()=>setOnlyFiles(x=>!x)}><Paperclip size={15} aria-hidden="true"/> Файлы</button>
    <span className="chatSearchCount" aria-live="polite">{filtered.length} сообщений</span>
   </div>
   {peopleResults.length>0&&<div className="chatPeopleResults" aria-label="Найденные участники"><small>Люди</small>{peopleResults.map(x=><button type="button" key={x.member.user_id} disabled={sending} onClick={()=>void openPersonChat(x.member.user_id)}><span className="chatPersonAvatar"><UserRound size={16} aria-hidden="true"/></span><span><b>{x.member.full_name}</b><small>{x.member.role_title||x.member.team||'Участник'}</small></span><em>Написать</em></button>)}</div>}
  </div>}
  <div className="chatMessages" ref={list} role="log" aria-label="Сообщения" aria-live={hasFilter?'off':'polite'} aria-relevant="additions" onLoadCapture={()=>{const el=list.current;if(el&&follow.current&&!hasFilter)el.scrollTop=el.scrollHeight}} onScroll={()=>{const el=list.current;if(!el||suppressModeScroll.current)return;const nearBottom=el.scrollHeight-el.scrollTop-el.clientHeight<85;follow.current=nearBottom;setJumpVisible(!nearBottom&&!hasFilter&&channelMessages.length>0)}}>
   {canLoadHistory&&<button type="button" className="chatHistoryMore" disabled={olderChatLoading||chatLoading} aria-busy={olderChatLoading} onClick={()=>void loadEarlierHistory()}>
    {olderChatLoading?'Загружаем…':'Загрузить предыдущие сообщения'}
   </button>}
   {chatLoading?<div className="chatEmpty" role="status"><span className="chatLoadingSpinner" aria-hidden="true"/><b>Загружаем сообщения…</b></div>:!entries.length?<div className="chatEmpty"><span className="chatEmptyIcon"><Search aria-hidden="true"/></span><b>{hasFilter?'Ничего не найдено':'Пока нет сообщений'}</b><p>{hasFilter?'Измените запрос или отключите фильтр.':'Начните обсуждение: сообщения увидят участники этого канала.'}</p></div>:
    entries.map(({message:m,startsDay,startsGroup,own,day,dayLabel})=>{
     const name=names[m.author_id]||'Система';
     const attachment=isChatAttachment(m);
     const caption=attachment?decodeChatAttachmentText(m.text||'').caption:'';
     const showText=!!m.text&&(m.kind==='text'||m.kind==='system');
     return <div className="chatEntry" key={m.id} data-chat-date={day}>
      {startsDay&&<div className="chatDateSeparator"><span>{dayLabel}</span></div>}
      <article className={'chatMsg '+(own?'mine':'theirs')+(startsGroup?' groupStart':' grouped')+(selectedMessages.includes(m.id)?' selected':'')+(canDeleteMessage(m)?' selectable':'')} data-message-id={m.id} aria-label={name+', '+formatChatTime(m.created_at)} aria-selected={selectedMessages.includes(m.id)}
       onPointerDown={e=>{rightClickPending.current=e.pointerType==='mouse'&&e.button===2?m.id:null}}
       onContextMenu={e=>{
        // Touch long-press and the keyboard context menu keep the browser's
        // native text selection/copy actions. Only a real right mouse click
        // selects or deselects a deletable message.
        if(e.button!==2||rightClickPending.current!==m.id||!canDeleteMessage(m)||
          (e.target as HTMLElement).closest('button,a,input,textarea,select'))return;
        e.preventDefault();
        rightClickPending.current=null;
        toggleMessageSelection(m);
       }}
       onClick={e=>{
        if(!selectedMessages.length||!canDeleteMessage(m)||
          (e.target as HTMLElement).closest('button,a,input,textarea,select')||
          window.getSelection()?.toString())return;
        toggleMessageSelection(m);
       }}
       onDoubleClick={e=>{if(e.button!==0||(e.target as HTMLElement).closest('button,a,input,textarea,select'))return;startReply(m)}}>
       {!own&&<span className={'chatAvatar '+(!startsGroup?'placeholder':'')} aria-hidden="true">{startsGroup?initials(name):''}</span>}
       <div className="chatMessageColumn">
        {startsGroup&&<div className="chatAuthor">{onOpenMember&&g.members.some(member=>member.user_id===m.author_id)?<button type="button" className="chatAuthorProfile" onClick={()=>onOpenMember(m.author_id)}>{own?'Вы':name}</button>:<b>{own?'Вы':name}</b>}<time dateTime={m.created_at}>{formatChatTime(m.created_at)}</time></div>}
        <div className="chatMessageContent">
         <div className="chatBubble">
         {m.reply_to_id&&<button type="button" className="chatReplyQuote" onClick={()=>jumpToChatMessage(m.reply_to_id!)} title="Перейти к исходному сообщению">
          <strong>{m.reply_author_id===me?.user_id?'Вы':names[m.reply_author_id||'']||'Участник'}</strong>
          <span>{m.reply_excerpt||'Сообщение'}</span>
         </button>}
         {showText&&<p>{highlightChatText(m.text||'',search)}</p>}
         {attachment&&<ChatAttachment message={m} onRefresh={refreshChatMediaUrl}/>}
         {caption&&<p className="chatAttachmentCaption">{highlightChatText(caption,search)}</p>}
         {m.kind==='system'&&!showText&&<p>Системное сообщение</p>}
         {!startsGroup&&<time className="chatInlineTime" dateTime={m.created_at}>{formatChatTime(m.created_at)}</time>}

        </div>
        {selectedMessages.length===0&&<div className="chatMessageActions" role="group" aria-label="Действия с сообщением">
         {!readOnly&&m.kind!=='system'&&<button type="button" aria-label="Ответить на сообщение" title="Ответить" disabled={sending||editBusy} onClick={()=>startReply(m)}><Reply size={16} aria-hidden="true"/></button>}
         <button type="button" aria-label="Копировать сообщение" title="Копировать" disabled={!m.text||(attachment&&!caption)} onClick={()=>void copyChatMessage(m)}><Copy size={16} aria-hidden="true"/></button>
         {canEditMessage(m)&&<button type="button" aria-label="Редактировать сообщение" title="Редактировать" disabled={editBusy} onClick={()=>startEditing(m)}><Pencil size={16} aria-hidden="true"/></button>}
         {!readOnly&&<button type="button" className={chatPins.some(p=>p.message_id===m.id)?'isPinned':''}
          disabled={!!pinBusy||(chatPins.length>=12&&!chatPins.some(p=>p.message_id===m.id))||(chatPins.some(p=>p.message_id===m.id&&p.pinned_by!==me?.user_id)&&!teacher)}
          aria-label={chatPins.some(p=>p.message_id===m.id)?'Открепить сообщение':'Закрепить сообщение'}
          aria-pressed={chatPins.some(p=>p.message_id===m.id)}
          title={chatPins.some(p=>p.message_id===m.id)?'Открепить':'Закрепить'}
          onClick={()=>void togglePin(m)}><Pin size={16} aria-hidden="true"/></button>}
        </div>}
        </div>
       </div>
      </article>
     </div>;
    })}
  </div>
  {jumpVisible&&<button type="button" className="chatJumpLatest" onClick={scrollToLatest}><ArrowDown aria-hidden="true" size={16}/> К последним сообщениям</button>}
  {recording&&<section className="chatCapturePanel" aria-label={recording==='audio'?'Запись аудио':'Запись видео'}>
   <div className="chatCaptureStatus">
    <span className="chatCaptureLive" aria-hidden="true"/><b>{recording==='audio'?'Записывается аудио':'Записывается видео'}</b>
    <time aria-label="Длительность записи">{formatRecordingDuration(recordElapsed)}</time>
   </div>
   {recording==='video'&&<video ref={liveCamera} autoPlay muted playsInline className="chatCaptureCamera" aria-label="Предпросмотр камеры"/>}
   <div className="chatCaptureActions">
    <button type="button" className="chatCaptureCancel" onClick={discardRecording}><Trash2 size={16} aria-hidden="true"/>Отменить</button>
    <button type="button" className="chatCaptureStop" onClick={()=>void toggleRecording(recording)}><Square size={14} fill="currentColor" aria-hidden="true"/>Завершить</button>
   </div>
  </section>}
  {recordingPreview&&<section className="chatCapturePanel chatCaptureReview" aria-label="Предпросмотр записи">
   <div className="chatCaptureStatus">
    {recordingPreview.kind==='audio'?<Mic size={17} aria-hidden="true"/>:<Video size={17} aria-hidden="true"/>}
    <b>{recordingPreview.kind==='audio'?'Аудиосообщение':'Видеосообщение'}</b>
    <time>{formatRecordingDuration(recordingPreview.duration)}</time>
   </div>
   {recordingPreview.kind==='audio'
    ?<div className="chatCaptureVoicePreview"><ChatVoicePlayer src={recordingPreview.url} messageId="draft-voice" durationHint={recordingPreview.duration} waveform={recordingPreview.waveform} fileName={recordingPreview.fileName}/></div>
    :<ChatVideoNote src={recordingPreview.url} preview/>}
   {recordingPreview.channelId!==channelId&&<p className="chatCaptureNote">Запись будет отправлена в исходный канал.</p>}
   {recordingPreview.blob.size>MAX_FILE_SIZE&&<p className="chatCaptureNote">Превышен лимит 25 МБ. Сохраните запись на устройство или повторите.</p>}
   <div className="chatCaptureActions">
    <button type="button" className="chatCaptureCancel" onClick={discardRecording} disabled={recordingSaving}><Trash2 size={16} aria-hidden="true"/>Удалить</button>
    <a className="chatCaptureDownload" href={recordingPreview.url} download={recordingPreview.fileName} aria-label="Сохранить запись на устройство"><Download size={17} aria-hidden="true"/></a>
    <button type="button" className="chatCaptureSend" disabled={recordingSaving||recordingPreview.blob.size>MAX_FILE_SIZE} onClick={()=>void sendRecordingPreview()}>
     <Send size={16} aria-hidden="true"/>{recordingSaving?(chatMediaPhase==='analyzing'?'Подготовка…':chatMediaPhase==='uploading'?'Загрузка…':'Публикация…'):'Отправить в чат'}
    </button>
   </div>
  </section>}
  {chatMediaError&&<div className="chatLocalError chatMediaError" role="alert"><span>{chatMediaError}</span></div>}
  {localError&&<div className="chatLocalError" role="alert"><span>{localError}</span><button type="button" aria-label="Скрыть ошибку" onClick={()=>setLocalError('')}><X size={16}/></button></div>}
  {!readOnly?<div className="chatCompose chatComposeCompact">
   <button type="button" className="chatResizeGrip"
    aria-label="Изменить высоту поля сообщения" title="Потяните вверх или вниз; можно использовать стрелки"
    onPointerDown={e=>{
     if(e.pointerType==='mouse'&&e.button!==0)return;
     const height=composer.current?.getBoundingClientRect().height;if(!height)return;
     composerDrag.current={y:e.clientY,height};
     e.currentTarget.setPointerCapture(e.pointerId);
     e.preventDefault();
    }}
    onPointerMove={e=>{
     const drag=composerDrag.current;if(!drag)return;
     manualComposerHeight.current=Math.max(44,Math.min(maxComposerHeight(),drag.height+drag.y-e.clientY));
     sizeComposer();
    }}
    onPointerUp={e=>{
     if(composerDrag.current)saveComposerHeight();
     composerDrag.current=null;
     if(e.currentTarget.hasPointerCapture(e.pointerId))e.currentTarget.releasePointerCapture(e.pointerId);
    }}
    onPointerCancel={e=>{
     composerDrag.current=null;
     if(e.currentTarget.hasPointerCapture(e.pointerId))e.currentTarget.releasePointerCapture(e.pointerId);
    }}
    onLostPointerCapture={()=>{composerDrag.current=null}}
    onKeyDown={e=>{
     if(e.key!=='ArrowUp'&&e.key!=='ArrowDown')return;
     e.preventDefault();
     const height=manualComposerHeight.current??composer.current?.getBoundingClientRect().height??44;
     manualComposerHeight.current=Math.max(44,Math.min(maxComposerHeight(),height+(e.key==='ArrowUp'?24:-24)));
     sizeComposer();
     saveComposerHeight();
    }}><span aria-hidden="true"/></button>
   {editingMessageId&&<div className="chatEditBanner" role="status">
    <Pencil size={17} aria-hidden="true"/>
    <div className="chatEditBannerText"><b>Редактирование сообщения</b><span>{messages.find(m=>m.id===editingMessageId)?.text||'Сообщение'}</span></div>
    <button type="button" disabled={editBusy} onClick={cancelEditing} aria-label="Отменить редактирование" title="Отменить редактирование"><X size={18} aria-hidden="true"/></button>
   </div>}
   {!editingMessageId&&replyingTo&&<div className="chatReplyBanner" role="status" aria-label="Ответ на сообщение">
    <Reply size={17} aria-hidden="true"/>
    <div className="chatReplyBannerText"><b>Ответ: {replyingTo.author_id===me?.user_id?'Вы':names[replyingTo.author_id]||'Участник'}</b><span>{replyExcerpt(replyingTo)}</span></div>
    <button type="button" disabled={sending} onClick={()=>setReplyingTo(null)} aria-label="Отменить ответ" title="Отменить ответ"><X size={18} aria-hidden="true"/></button>
   </div>}
   {mentionMatch&&<div className="chatAddressList chatMentionList" aria-label="Упомянуть участника"><small><AtSign size={14} aria-hidden="true"/> Упомянуть в текущем чате</small>{mentionSuggestions.map(x=><button type="button" key={x.member.user_id} onClick={()=>insertMention(x.member.user_id)}><b>{x.member.full_name}</b><span>{x.member.role_title||x.member.team||'Участник'}</span></button>)}{!mentionSuggestions.length&&<span>Участник не найден.</span>}</div>}
   {showProcessTags&&<details id="chat-process-tags" className="chatProcessTags" open={processTagsOpen} onToggle={e=>setProcessTagsOpen(e.currentTarget.open)}><summary>Сообщение для политического процесса</summary><small>Добавьте тег, чтобы направить сообщение в публичную ленту.</small><div aria-label="Теги сообщения">{PROCESS_TAGS.map(t=><button type="button" key={t.key} onClick={()=>{if(!composerText.includes('#'+t.key))setComposerText(composerText+(composerText?' ':'')+'#'+t.key);if(window.matchMedia('(max-width:760px)').matches)setProcessTagsOpen(false);composer.current?.focus()}}>{t.label}</button>)}</div></details>}
   {!editingMessageId&&readyFile&&<div className="chatPendingAttachment" aria-label="Подготовлено вложение">
    <Paperclip aria-hidden="true" size={16}/><span title={readyFile.file.name}>{readyFile.file.name} · {formatBytes(readyFile.file.size)}</span>
    <button type="button" disabled={sending||uploading} aria-label="Убрать вложение" onClick={()=>setPendingFile(null)}><X size={17} aria-hidden="true"/></button>
   </div>}
   <div className="chatInputRow">
    <textarea ref={composer} aria-label={editingMessageId?'Редактировать сообщение':'Ваше сообщение'} rows={1} enterKeyHint="enter" value={composerText} onChange={e=>setComposerText(e.target.value)}
     placeholder={editingMessageId?'Изменить сообщение':channelId?'Сообщение · @фамилия для упоминания':'Выберите чат'}
     maxLength={editingMessageId?20000:undefined}
     disabled={!channelId||chatLoading} readOnly={sending||editBusy} aria-busy={sending||editBusy}
     onKeyDown={e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&!e.nativeEvent.isComposing){e.preventDefault();void send()}}}/>
   </div>
   <div className="chatComposeActions">
    <div className="chatAttachWrap" ref={attachWrap}>
     <button type="button" ref={attachmentButton} className={'chatIconButton chatAttachButton '+(attachOpen?'active':'')}
      aria-label="Прикрепить файл" aria-haspopup="menu" aria-expanded={attachOpen}
      disabled={!!editingMessageId||!channelId||uploading||chatLoading||!!recording||!!recordingPreview||recordingSaving}
      onClick={()=>setAttachOpen(v=>!v)}><Paperclip aria-hidden="true"/></button>
     {attachOpen&&<div className="chatAttachMenu" role="menu" aria-label="Добавить в чат">
      <button type="button" role="menuitem" onClick={()=>{setAttachOpen(false);uploadInput.current?.click()}}>
       <Paperclip aria-hidden="true" size={18}/>Файл, фото, аудио или видео
      </button>
     </div>}
     <input ref={uploadInput} type="file" hidden accept={FILE_ACCEPT} aria-label="Выбрать файл для чата"
      onChange={e=>{const file=e.target.files?.[0];if(file)stageAttachment(file)}}/>
    </div>
    <button type="button" className={'chatIconButton chatMediaShortcut '+(recording==='audio'?'isRecording':'')}
     disabled={!!editingMessageId||!channelId||uploading||chatLoading||recordingSaving||!!recordingPreview||recording==='video'}
     aria-label={recording==='audio'?'Завершить запись аудио':'Записать аудиосообщение'}
     title={recording==='audio'?'Завершить запись':'Короткое нажатие — запись, удержание — записать и отправить'}
     onPointerDown={e=>{if(e.pointerType!=='mouse'||e.button===0)beginHold('audio')}}
     onPointerUp={releaseHold} onPointerCancel={cancelHold} onPointerLeave={e=>{if(e.pointerType==='mouse')releaseHold()}}
     onClick={()=>{if(Date.now()<heldClickUntil.current)return;void toggleRecording('audio')}}>
     <Mic aria-hidden="true" size={19}/>
    </button>
    <button type="button" className={'chatIconButton chatMediaShortcut '+(recording==='video'?'isRecording':'')}
     disabled={!!editingMessageId||!channelId||uploading||chatLoading||recordingSaving||!!recordingPreview||recording==='audio'}
     aria-label={recording==='video'?'Завершить запись видео':'Записать видеосообщение'}
     title={recording==='video'?'Завершить запись':'Короткое нажатие — запись, удержание — записать и отправить'}
     onPointerDown={e=>{if(e.pointerType!=='mouse'||e.button===0)beginHold('video')}}
     onPointerUp={releaseHold} onPointerCancel={cancelHold} onPointerLeave={e=>{if(e.pointerType==='mouse')releaseHold()}}
     onClick={()=>{if(Date.now()<heldClickUntil.current)return;void toggleRecording('video')}}>
     <Video aria-hidden="true" size={19}/>
    </button>
    {showProcessTags&&<button type="button" className="chatIconButton chatProcessTagMobileButton" aria-label="Теги политического процесса" title="Сообщение для политического процесса" aria-controls="chat-process-tags" aria-expanded={processTagsOpen} disabled={chatLoading||!channelId} onClick={()=>setProcessTagsOpen(v=>!v)}><span aria-hidden="true">#</span></button>}
    {(uploading||recordingSaving||recording)&&<span className="chatComposerHint" aria-live="polite">
     {uploading?'Загружается вложение…':recordingSaving?(chatMediaPhase==='analyzing'?'Анализируется запись…':chatMediaPhase==='uploading'?'Загружается запись…':'Публикуется сообщение…'):'Идёт запись…'}
    </span>}
    <button type="button" className="chatSendButton iconOnly"
     disabled={editingMessageId?editBusy||chatLoading||!composerText.trim()||!channelId:sending||uploading||chatLoading||(!text.trim()&&!readyFile)||!channelId}
     onClick={()=>void send()} aria-label={editingMessageId?'Сохранить изменения':'Отправить сообщение'} title={editingMessageId?'Сохранить изменения':'Отправить'}>
     {editingMessageId?<Check aria-hidden="true" size={20}/>:<Send aria-hidden="true" size={20}/>}</button>
   </div>
  </div>:<div className="chatGuestNote">Гостевой режим: просмотр переписки без отправки сообщений.</div>}
 </aside>;
 return overlay||expanded||phonePortal?createPortal(chatView,document.body):chatView;
}
function MessageIcon(){return <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 11.5a8 8 0 0 1-8 8 8.2 8.2 0 0 1-3.5-.8L4 20l1.3-4.4A8 8 0 1 1 20 11.5Z"/></svg>}
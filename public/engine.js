//=================== STATE & STORAGE ===================
let _lsFullToastAt=0;
const LS = {
  get(k,d){try{const v=localStorage.getItem(k);return v?JSON.parse(v):d;}catch(e){return d;}},
  // A quota failure repeats for every key of the same flush (saveAll writes ~14
  // keys every 2s), so the warning is rate-limited rather than one toast per key.
  set(k,v){try{localStorage.setItem(k,JSON.stringify(v));}catch(e){
    const now=Date.now();
    if(now-_lsFullToastAt>30000){_lsFullToastAt=now;toast('Storage full — recent changes may not be saved');}
  }}
};
let songs = LS.get('music_player_songs',[]);
let playlists = LS.get('music_player_playlists',[]);
let queue = LS.get('music_player_queue',[]);
let volume = LS.get('music_player_volume',0.8);
let shuffle = LS.get('music_player_shuffle',false);
let repeat = LS.get('music_player_repeat','off');
let infinitePlay = LS.get('music_player_infinite', true); // auto-queue related songs
let infiniteFetching = false; // guard against duplicate suggestion fetches
let playCounts = LS.get('music_player_play_counts',{});
let ratings = LS.get('music_player_ratings',{});
let loves = LS.get('music_player_loves',{});
let lastPlayed = LS.get('music_player_last_played',{});
let lyricsStore = LS.get('music_player_lyrics',{});
let lyricsFetchingIds = new Set();
let lyricsFetchPromises = new Map();
let lyricsWriteVersion = {};
// Session-scoped negative cache: songs confirmed to have no lyrics anywhere are
// not re-searched on every replay/preload/view-open. Cleared by the manual retry.
const lyricsFetchMisses = new Set();
let history = LS.get('music_player_history',[]);
let playlistSongStore = LS.get('music_player_playlist_song_store',{});
let prefs = LS.get('music_player_preferences',{accentMode:'album',vizMode:0,vizOpacity:35,vizSensitivity:65,fixedColor:'#ff4d8d',compact:false,showArt:true});
if(prefs.vizSensitivity==null)prefs.vizSensitivity=65;
if(prefs.crossfade==null)prefs.crossfade=0;
if(prefs.castReceiverAppId==null)prefs.castReceiverAppId='';
if(prefs.desktopGlassBlur==null)prefs.desktopGlassBlur=28;
if(prefs.desktopGlassOpacity==null)prefs.desktopGlassOpacity=72;
if(prefs.progressStyle==null)prefs.progressStyle=0;
const PROGRESS_STYLES = [
  'Straight Line',
  'Sine Wave'
];
const isDesktopShell=!!window.wavelyDesktop?.isElectron;
if(isDesktopShell)document.documentElement.classList.add('desktop-shell');
function applyDesktopGlass(){
  const blur=Math.max(0,Math.min(60,+(prefs.desktopGlassBlur??28)));
  const opacityPct=Math.max(20,Math.min(100,+(prefs.desktopGlassOpacity??72)));
  document.documentElement.style.setProperty('--glass-blur',blur+'px');
  document.documentElement.style.setProperty('--app-bg-opacity',isDesktopShell?(opacityPct/100):1);
  if(isDesktopShell)window.wavelyDesktop.setGlassSettings({blur,opacity:opacityPct/100});
}
applyDesktopGlass();
async function syncDesktopWindowState(){
  if(!isDesktopShell||!window.wavelyDesktop?.isWindowMaximized)return;
  try{
    const maximized=await window.wavelyDesktop.isWindowMaximized();
    document.documentElement.classList.toggle('window-maximized',!!maximized);
  }catch(e){}
}
syncDesktopWindowState();
window.addEventListener('resize',()=>setTimeout(syncDesktopWindowState,80));
let eqSettings = LS.get('music_player_eq_settings',{bands:new Array(10).fill(0),preset:'Flat',enabled:false});
let sortState = LS.get('music_player_sort',{field:'title',dir:1});
let currentView = LS.get('music_player_view','songs');
let currentParam = null;

let currentIndex = -1;       // index within queue
let isPlaying = false;
let selectedSongs = new Set();
const MEMORY_SAVER = true;
const VIZ_NAMES=[
  'Waveform Ring','Frequency Bars','Particle Storm','Aurora Waves','Spectrum Mirror',
  'Bloom Circle','Starburst Lines','DNA Helix','Confetti Bars','Ripple Grid',
  'Orbit Swarm','Tunnel Scope','Liquid Ribbons','Neon City','Pulse Flower',
  'Wave Terrain','Comet Trails','Prism Fan','Heartbeat Scope','Galaxy Spiral',
  'Bass Halo','Crystal Rain','Vortex Bars','Solar Flares','Audio Nebula',
  'Laser Lattice','Echo Rings','Pixel Pulse','Orbital Equalizer','Thunder Lines',
  'Cherry Prism','Arctic Radar','Solar Punch','Lagoon Static','Cotton Spectrum',
  'Pastel Orbit','Sunset Coil','Clay Pulse'
];
const VIZ_REMOVED_MODES=new Set([5,6,7,9,10,11,12,13,14,15,16,17,19,20,21,22,23,25,26,27,28,29,30,31,33,34,35,37]);
const VIZ_ALL_NAMES=[...VIZ_NAMES];
const VIZ_RENDER_MODES=VIZ_ALL_NAMES.map((_,i)=>i).filter(i=>!VIZ_REMOVED_MODES.has(i));
VIZ_NAMES.splice(0,VIZ_NAMES.length,...VIZ_RENDER_MODES.map(i=>VIZ_ALL_NAMES[i]));
function normalizeVizMode(v){
  v=Number(v);
  return Number.isFinite(v)?Math.max(0,Math.min(VIZ_NAMES.length-1,Math.floor(v))):0;
}
function vizLabel(i){return `${String(i+1).padStart(2,'0')}. ${VIZ_NAMES[i]}`;}
function setVizMode(mode,{notify=true}={}){
  vizMode=normalizeVizMode(mode);
  prefs.vizMode=vizMode;
  saveAll();
  if(notify)toast('Visualizer: '+vizLabel(vizMode));
  return vizMode;
}
function setProgressBarStyle(style, {notify=true}={}) {
  style = Math.max(0, Math.min(PROGRESS_STYLES.length - 1, +style));
  prefs.progressStyle = style;
  saveAll();
  drawProgressCanvas();
  const select = document.getElementById('set_prog_style');
  if (select) select.value = style;
  if (notify) toast('Progress Bar: ' + PROGRESS_STYLES[style]);
  return style;
}
function cycleProgressBar(direction = 1) {
  const current = +prefs.progressStyle || 0;
  const next = (current + direction + PROGRESS_STYLES.length) % PROGRESS_STYLES.length;
  setProgressBarStyle(next);
}
let vizMode = normalizeVizMode(prefs.vizMode);
prefs.vizMode=vizMode;
let sleepTimer = null, sleepEnd = 0;

let audio = document.getElementById('audio');
let audioNext = document.getElementById('audioNext');
const audioEls = [audio,audioNext];
audioEls.forEach(el=>{el.preload=MEMORY_SAVER?'metadata':'auto';el.volume=volume;});
audioNext.preload = MEMORY_SAVER?'none':'auto';
let nextPreload = {songId:null, objectUrl:null, token:0};
let transitionInProgress=false;
let autoTransitionStartedFor=null;

//=================== INDEXEDDB ===================
let db;
function openDB(){return new Promise((res)=>{
  const r = indexedDB.open('music_player_db',2);
  r.onupgradeneeded=e=>{const d=e.target.result;
    if(!d.objectStoreNames.contains('audio_blobs'))d.createObjectStore('audio_blobs');
    if(!d.objectStoreNames.contains('artwork_blobs'))d.createObjectStore('artwork_blobs');};
  r.onsuccess=e=>{db=e.target.result;res();};
  r.onerror=()=>res();
});}
function idbPut(store,key,val){return new Promise((res)=>{if(!db)return res(false);
  try{
    const tx=db.transaction(store,'readwrite');
    tx.objectStore(store).put(val,key);
    tx.oncomplete=()=>res(true);
    tx.onerror=()=>res(false);
    tx.onabort=()=>res(false);
  }catch(e){res(false);}
});}
function idbGet(store,key){return new Promise((res)=>{if(!db)return res(null);
  try{
    const tx=db.transaction(store,'readonly');
    const rq=tx.objectStore(store).get(key);
    rq.onsuccess=()=>res(rq.result);
    rq.onerror=()=>res(null);
  }catch(e){res(null);}
});}
function idbDel(store,key){return new Promise((res)=>{if(!db)return res(false);
  try{
    const tx=db.transaction(store,'readwrite');
    tx.objectStore(store).delete(key);
    tx.oncomplete=()=>res(true);
    tx.onerror=()=>res(false);
    tx.onabort=()=>res(false);
  }catch(e){res(false);}
});}

//=================== WAV / DEMO AUDIO GENERATION ===================
function makeWav(notes, tempo, waveType){
  // notes: array of {f:freq(Hz),d:beats}; generate simple synth WAV
  const sr=22050; let total=0; notes.forEach(n=>total+=n.d*(60/tempo));
  const loopCount=Math.max(1,Math.ceil(20/total)); // ~20s
  const len=Math.floor(sr*total*loopCount);
  const buf=new Float32Array(len);
  let pos=0;
  for(let lc=0;lc<loopCount;lc++){
    notes.forEach(n=>{
      const ns=Math.floor(n.d*(60/tempo)*sr);
      for(let i=0;i<ns;i++){
        const t=i/sr; const env=Math.min(1,i/200)*Math.max(0,1-i/ns);
        let s;
        if(waveType==='saw')s=2*((t*n.f)%1)-1;
        else if(waveType==='square')s=Math.sin(2*Math.PI*n.f*t)>0?0.5:-0.5;
        else s=Math.sin(2*Math.PI*n.f*t);
        // add gentle harmonic + bass
        s=s*0.5+0.2*Math.sin(2*Math.PI*n.f*0.5*t);
        if(pos+i<len)buf[pos+i]+=s*env*0.5;
      }
      pos+=ns;
    });
  }
  // encode WAV 16-bit mono
  const ab=new ArrayBuffer(44+len*2);const dv=new DataView(ab);
  const ws=(o,s)=>{for(let i=0;i<s.length;i++)dv.setUint8(o+i,s.charCodeAt(i));};
  ws(0,'RIFF');dv.setUint32(4,36+len*2,true);ws(8,'WAVE');ws(12,'fmt ');
  dv.setUint32(16,16,true);dv.setUint16(20,1,true);dv.setUint16(22,1,true);
  dv.setUint32(24,sr,true);dv.setUint32(28,sr*2,true);dv.setUint16(32,2,true);dv.setUint16(34,16,true);
  ws(36,'data');dv.setUint32(40,len*2,true);
  let off=44;for(let i=0;i<len;i++){let v=Math.max(-1,Math.min(1,buf[i]));dv.setInt16(off,v*32767,true);off+=2;}
  return new Blob([ab],{type:'audio/wav'});
}
const N={C4:261.6,D4:293.7,E4:329.6,F4:349.2,G4:392,A4:440,B4:493.9,C5:523.3,D5:587.3,E5:659.3,G5:784,A3:220,E3:164.8,G3:196};

//=================== ALBUM ART (SVG) ===================
function genArt(seed, initials){
  const palettes=[['#ff6b6b','#feca57'],['#5f27cd','#48dbfb'],['#ff9ff3','#f368e0'],
    ['#00d2d3','#54a0ff'],['#1dd1a1','#10ac84'],['#ff4d8d','#7a3cff'],['#feca57','#ff6348'],['#48dbfb','#0abde3']];
  const p=palettes[seed%palettes.length];
  const svg=`<svg xmlns='http://www.w3.org/2000/svg' width='300' height='300'>
    <defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'>
    <stop offset='0' stop-color='${p[0]}'/><stop offset='1' stop-color='${p[1]}'/></linearGradient></defs>
    <rect width='300' height='300' fill='url(#g)'/>
    <circle cx='${60+seed*30%200}' cy='${80+seed*50%160}' r='90' fill='rgba(255,255,255,0.12)'/>
    <text x='150' y='168' font-size='90' font-family='sans-serif' font-weight='800' fill='rgba(255,255,255,0.92)' text-anchor='middle'>${initials}</text>
    </svg>`;
  return 'data:image/svg+xml;base64,'+btoa(unescape(encodeURIComponent(svg)));
}

//=================== DEMO DATA ===================
async function seedDemo(){
  if(songs.length>0)return;
  const demo=[
    {title:'Neon Sunrise',artist:'Aurora Sky',album:'Midnight Glow',genre:'Electronic',year:2023,
      notes:[{f:N.C5,d:0.5},{f:N.E5,d:0.5},{f:N.G5,d:1},{f:N.A4,d:0.5},{f:N.C5,d:0.5},{f:N.E5,d:1}],tempo:120,wave:'saw'},
    {title:'Velvet Dreams',artist:'Luna Waves',album:'Ocean Heart',genre:'Pop',year:2022,
      notes:[{f:N.A4,d:0.5},{f:N.C5,d:0.5},{f:N.D5,d:0.5},{f:N.E5,d:0.5},{f:N.D5,d:1},{f:N.C5,d:1}],tempo:100,wave:'sine'},
    {title:'Crimson Road',artist:'The Embers',album:'Wildfire',genre:'Rock',year:2021,
      notes:[{f:N.E4,d:0.5},{f:N.G4,d:0.5},{f:N.A4,d:0.5},{f:N.B4,d:0.5},{f:N.A4,d:0.5},{f:N.G4,d:1}],tempo:140,wave:'square'},
    {title:'Quiet Hours',artist:'Sage Moon',album:'Stillness',genre:'Jazz',year:2020,
      notes:[{f:N.D4,d:1},{f:N.F4,d:0.5},{f:N.A4,d:0.5},{f:N.C5,d:1},{f:N.A4,d:1}],tempo:80,wave:'sine'},
    {title:'Electric Pulse',artist:'Aurora Sky',album:'Midnight Glow',genre:'Electronic',year:2023,
      notes:[{f:N.G4,d:0.25},{f:N.G4,d:0.25},{f:N.C5,d:0.5},{f:N.E5,d:0.5},{f:N.G5,d:0.5},{f:N.E5,d:0.5},{f:N.C5,d:0.5}],tempo:128,wave:'saw'}
  ];
  const demoLrc='[ti:Neon Sunrise]\n[ar:Aurora Sky]\n[al:Midnight Glow]\n[00:00.50] Neon lights are calling\n[00:03.20] Through the city haze\n[00:06.50] Sunrise on the skyline\n[00:09.80] Lost in better days\n[00:13.00] Hold on to the moment\n[00:16.30] Let the colors play\n[00:19.50] Neon sunrise rising\n[00:22.80] Never fade away\n[00:26.00] \n[00:27.00] Dancing through the midnight\n[00:30.20] Chasing every dream\n[00:33.50] Glowing in the starlight\n[00:36.80] Nothing as it seems\n[00:40.00] Hold on to the moment\n[00:43.20] Let the colors play\n[00:46.50] Neon sunrise rising\n[00:49.80] Never fade away';
  let i=0;
  for(const d of demo){
    const id='demo_'+i;
    const blob=makeWav(d.notes,d.tempo,d.wave);
    const initials=d.artist.split(' ').map(w=>w[0]).join('').slice(0,2).toUpperCase();
    const art=genArt(i,initials);
    const song={id,title:d.title,artist:d.artist,album:d.album,genre:d.genre,year:d.year,
      track:i+1,duration:0,art,demo:true};
    await idbPut('audio_blobs',id,blob);
    songs.push(song);
    if(i===0)lyricsStore[id]=demoLrc;
    i++;
  }
  saveSongs();LS.set('music_player_lyrics',lyricsStore);
}

//=================== PERSIST HELPERS ===================
function saveSongs(){LS.set('music_player_songs',songs.filter(s=>!s.online));}
function savePlaylists(){LS.set('music_player_playlists',playlists);}
function savePlaylistSongStore(){LS.set('music_player_playlist_song_store',playlistSongStore);}
function snapshotSong(s){
  if(!s)return null;
  return {
    id:s.id,saavnId:s.saavnId||null,title:s.title||'Unknown',artist:s.artist||'Unknown Artist',
    album:s.album||'',genre:s.genre||'',year:s.year||'',duration:+(s.duration||0),
    art:s.art||'',streamUrl:s.streamUrl||'',downloadUrl:s.downloadUrl||[],
    online:!!s.online,format:s.format||'',hasLyrics:!!s.hasLyrics,lyricsId:s.lyricsId||null
  };
}
// Songs rebuilt from history snapshots live in their own session cache. They must
// NOT be pushed into `songs` (the library): doing so resurrected tracks the user
// had deleted (deleteSong removed the row but left the history entry behind, so
// opening History re-added it and the next saveSongs() persisted it), and it
// inflated every library view, count and statistic with non-library entries.
const historySongCache={};
function restoreHistorySong(entry){
  if(!entry)return null;
  if(!entry.song&&entry.id){
    const existing=songs.find(x=>x.id===entry.id)||(typeof saavnSongCache!=='undefined'&&saavnSongCache[entry.id]);
    if(existing){entry.song=snapshotSong(existing);}
  }
  let s=songs.find(x=>x.id===entry.id);
  if(!s&&typeof saavnSongCache!=='undefined')s=saavnSongCache[entry.id];
  if(!s&&entry.song){
    s=historySongCache[entry.song.id];
    if(!s){
      s={...entry.song};
      // Keyed by id so repeated lookups hand back the SAME object — callers like
      // applyItunesArt mutate the song they are given.
      if(s.id){
        historySongCache[s.id]=s;
        if(s.online&&typeof saavnSongCache!=='undefined')saavnSongCache[s.id]=s;
      }
    }
  }
  return s||null;
}
// Fast O(1) song lookup. Rebuilt only when the songs array reference or length changes.
let _songMap=null,_songMapRef=null,_songMapLen=-1;
function _ensureSongMap(){
  if(_songMap&&_songMapRef===songs&&_songMapLen===songs.length)return;
  _songMap=new Map();for(const s of songs)_songMap.set(s.id,s);
  _songMapRef=songs;_songMapLen=songs.length;
}
function getSongById(id){
  const stored=playlistSongStore[id];
  if(stored&&typeof saavnSongCache!=='undefined')saavnSongCache[id]=stored;
  _ensureSongMap();
  const local=_songMap.get(id);
  if(local)return local;
  if(typeof saavnSongCache!=='undefined'&&saavnSongCache[id])return saavnSongCache[id];
  const h=history.find(e=>e.id===id);
  if(h)return restoreHistorySong(h);
  return stored||null;
}
function rememberPlaylistSong(id){
  const s=getSongById(id);
  if(!s)return false;
  if(s.online||!songs.some(x=>x.id===id)){
    playlistSongStore[id]=snapshotSong(s);
    savePlaylistSongStore();
  }
  return true;
}
let saveAllTimer=null;
let historyDirty=true; // gates the heavy history/playCounts stringify to flushes that changed them
function saveAll(){
  // Debounce saves to avoid excessive localStorage writes (batch up to 2s)
  if(saveAllTimer)return;
  saveAllTimer=setTimeout(()=>{
    saveAllTimer=null;
    LS.set('music_player_queue',queue);LS.set('music_player_volume',volume);
    LS.set('music_player_shuffle',shuffle);LS.set('music_player_repeat',repeat);
    LS.set('music_player_ratings',ratings);
    LS.set('music_player_loves',loves);
    LS.set('music_player_preferences',prefs);LS.set('music_player_eq_settings',eqSettings);
    LS.set('music_player_sort',sortState);LS.set('music_player_view',currentView);
    // History entries are ~1KB each (full song snapshots) — only re-serialize the
    // heavy keys when playback/history actually changed, not on every pref tweak.
    if(historyDirty){
      history=history.map(e=>e.song?e:{...e,song:snapshotSong(getSongById(e.id))}).slice(0,500);
      LS.set('music_player_play_counts',playCounts);
      LS.set('music_player_last_played',lastPlayed);
      LS.set('music_player_history',history.slice(0,500));
      historyDirty=false;
    }
  },2000);
}
// Immediate save for critical data (used before unload)
function saveAllImmediate(){
  history=history.map(e=>e.song?e:{...e,song:snapshotSong(getSongById(e.id))}).slice(0,500);
  LS.set('music_player_queue',queue);LS.set('music_player_volume',volume);
  LS.set('music_player_shuffle',shuffle);LS.set('music_player_repeat',repeat);
  LS.set('music_player_play_counts',playCounts);LS.set('music_player_ratings',ratings);
  LS.set('music_player_loves',loves);LS.set('music_player_last_played',lastPlayed);
  LS.set('music_player_preferences',prefs);LS.set('music_player_eq_settings',eqSettings);
  LS.set('music_player_sort',sortState);LS.set('music_player_view',currentView);
  LS.set('music_player_history',history.slice(0,500));
}

//=================== COLOR EXTRACTION (k-means-ish) & TRANSITIONS ===================
let colorTransitionRAF = null;
let currentAppliedColors = {
  prim: [122, 60, 255],
  sec: [60, 42, 110],
  acc: [255, 77, 141]
};

function interpolateColor(c1, c2, t) {
  return [
    Math.round(c1[0] + (c2[0] - c1[0]) * t),
    Math.round(c1[1] + (c2[1] - c1[1]) * t),
    Math.round(c1[2] + (c2[2] - c1[2]) * t)
  ];
}

function writeColorsToDOM(prim, sec, acc, {favicon = true} = {}) {
  const rs = document.documentElement.style;
  const accColor = rgb(acc);
  rs.setProperty('--color-primary', rgb(prim));
  rs.setProperty('--color-secondary', rgb(sec));
  rs.setProperty('--color-accent', accColor);
  rs.setProperty('--color-bg-start', rgb(darken(prim, 0.5)));
  rs.setProperty('--color-bg-end', rgb(darken(sec, 0.25)));
  vizColors = [rgb(prim), rgb(sec), accColor];
  // Rebuilding the favicon makes the browser re-parse an SVG data URL — far too
  // costly for every frame of a transition, so intermediate steps skip it.
  if (!favicon) return;
  try {
    const faviconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="${accColor}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12c2.5-4 5-4 7.5 0s5 4 7.5 0 5-4 7.5 0"/></svg>`;
    const link = document.querySelector('link[rel="icon"]');
    if (link) link.href = 'data:image/svg+xml;utf8,' + encodeURIComponent(faviconSvg);
  } catch(e) {}
}

// ---- OKLab: perceptually uniform, so cluster distances match how different
// colours actually LOOK, and a cluster mean of two saturated hues stays
// saturated instead of collapsing to the muddy grey an sRGB mean gives.
function srgbToOklab(r,g,b){
  const f=v=>{v/=255;return v<=0.04045?v/12.92:Math.pow((v+0.055)/1.055,2.4);};
  const R=f(r),G=f(g),B=f(b);
  const l=Math.cbrt(0.4122214708*R+0.5363325363*G+0.0514459929*B);
  const m=Math.cbrt(0.2119034982*R+0.6806995451*G+0.1073969566*B);
  const s=Math.cbrt(0.0883024619*R+0.2817188376*G+0.6299787005*B);
  return [0.2104542553*l+0.7936177850*m-0.0040720468*s,
          1.9779984951*l-2.4285922050*m+0.4505937099*s,
          0.0259040371*l+0.7827717662*m-0.8086757660*s];
}
function oklabToSrgb(L,a,bb){
  const l=(L+0.3963377774*a+0.2158037573*bb)**3;
  const m=(L-0.1055613458*a-0.0638541728*bb)**3;
  const s=(L-0.0894841775*a-1.2914855480*bb)**3;
  const g=v=>{v=v<=0.0031308?12.92*v:1.055*Math.pow(v,1/2.4)-0.055;
    return Math.max(0,Math.min(255,Math.round(v*255)));};
  return [g(4.0767416621*l-3.3077115913*m+0.2309699292*s),
          g(-1.2684380046*l+2.6097574011*m-0.3413193965*s),
          g(-0.0041960863*l-0.7034186147*m+1.7076147010*s)];
}
const chroma=c=>Math.hypot(c[1],c[2]);
// Deterministic PRNG: the same cover must always yield the same palette.
function mulberry32(a){return function(){a|=0;a=a+0x6D2B79F5|0;
  let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;
  return ((t^t>>>14)>>>0)/4294967296;};}

const PALETTE_K=5;
const NEUTRAL_CHROMA=0.035;   // below this a cluster reads as grey
const ACCENT_MIN_SHARE=0.02;  // a colour must cover 2% of the art to be the accent
// writeColorsToDOM derives the page background from these as darken(prim,0.5)
// and darken(sec,0.25). A dark cover's dominant cluster is a near-black shadow,
// which halved leaves the whole UI black — and since the sidebar and player bar
// are semi-transparent glass, they go black with it. Clamp lightness into a
// usable band. Only L moves: hue and chroma are untouched, so the result stays
// faithful to the artwork and a greyscale cover still reads neutral.
const BG_L_MIN=0.46, BG_L_MAX=0.82;
function bgLab(lab){
  return [Math.min(BG_L_MAX,Math.max(BG_L_MIN,lab[0])),lab[1],lab[2]];
}

function extractColors(img, duration = 0.35){
  const N=64;
  const c=document.createElement('canvas');c.width=N;c.height=N;
  const ctx=c.getContext('2d',{willReadFrequently:true});
  ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high';
  try{ctx.drawImage(img,0,0,N,N);}catch(e){return;}
  let data;try{data=ctx.getImageData(0,0,N,N).data;}catch(e){return;}

  // Transparent art (PNG covers) would otherwise contribute black pixels.
  const pts=[];let hash=0;
  for(let i=0;i<data.length;i+=4){
    if(data[i+3]<250)continue;
    const r=data[i],g=data[i+1],b=data[i+2];
    pts.push(srgbToOklab(r,g,b));
    hash=(hash*31+r*65536+g*256+b)&0xffffffff;
  }
  if(pts.length<PALETTE_K)return;

  // k-means++ seeding, deterministic in the image's own pixels.
  const rand=mulberry32(Math.abs(hash)||1);
  const d2=(p,q)=>(p[0]-q[0])**2+(p[1]-q[1])**2+(p[2]-q[2])**2;
  const cents=[pts[Math.floor(rand()*pts.length)].slice()];
  while(cents.length<PALETTE_K){
    const dists=pts.map(p=>Math.min(...cents.map(q=>d2(p,q))));
    const total=dists.reduce((a,b)=>a+b,0);
    if(total<=0){cents.push(pts[Math.floor(rand()*pts.length)].slice());continue;}
    let r=rand()*total,idx=0;
    for(let i=0;i<dists.length;i++){r-=dists[i];if(r<=0){idx=i;break;}}
    cents.push(pts[idx].slice());
  }

  // Lloyd's algorithm, run to convergence rather than a fixed iteration count.
  let assign=new Array(pts.length).fill(0);
  for(let it=0;it<20;it++){
    for(let i=0;i<pts.length;i++){
      let bi=0,bd=Infinity;
      for(let ci=0;ci<cents.length;ci++){const d=d2(pts[i],cents[ci]);if(d<bd){bd=d;bi=ci;}}
      assign[i]=bi;
    }
    const sums=cents.map(()=>[0,0,0,0]);
    for(let i=0;i<pts.length;i++){const s=sums[assign[i]];
      s[0]+=pts[i][0];s[1]+=pts[i][1];s[2]+=pts[i][2];s[3]++;}
    let moved=0;
    for(let ci=0;ci<cents.length;ci++){
      const s=sums[ci];
      if(!s[3]){
        // Empty cluster: re-seed at the worst-represented point instead of
        // leaving a stale centroid, which silently drops k below PALETTE_K.
        let wi=0,wd=-1;
        for(let i=0;i<pts.length;i++){
          const d=Math.min(...cents.map(q=>d2(pts[i],q)));
          if(d>wd){wd=d;wi=i;}
        }
        cents[ci]=pts[wi].slice();moved=Infinity;continue;
      }
      const nx=[s[0]/s[3],s[1]/s[3],s[2]/s[3]];
      moved=Math.max(moved,Math.sqrt(d2(cents[ci],nx)));
      cents[ci]=nx;
    }
    if(moved<1e-4)break;
  }

  // Counts from the FINAL assignment (the old code read a stale pre-move count).
  const counts=cents.map(()=>0);
  for(let i=0;i<pts.length;i++)counts[assign[i]]++;
  const clusters=cents.map((lab,i)=>({lab,n:counts[i],ch:chroma(lab)}))
    .filter(c2=>c2.n>0).sort((a,b)=>b.n-a.n);
  if(!clusters.length)return;

  // Primary/secondary: biggest clusters, preferring ones that carry actual hue,
  // but falling back to the raw biggest so a genuinely greyscale cover stays grey.
  const tinted=clusters.filter(c2=>c2.ch>=NEUTRAL_CHROMA);
  const ranked=tinted.length?tinted.concat(clusters.filter(c2=>c2.ch<NEUTRAL_CHROMA)):clusters;
  const prim=oklabToSrgb(...bgLab(ranked[0].lab));
  const sec=oklabToSrgb(...bgLab((ranked[1]||ranked[0]).lab));

  // Accent: chroma weighted by how much of the cover the colour occupies, so a
  // few stray neon pixels can't outrank the artwork's real dominant hue.
  const floor=pts.length*ACCENT_MIN_SHARE;
  const cands=clusters.filter(c2=>c2.ch>=NEUTRAL_CHROMA&&c2.n>=floor);
  const accLab=(cands.length?cands:clusters)
    .map(c2=>({c:c2,score:c2.ch*Math.log(1+c2.n)}))
    .sort((a,b)=>b.score-a.score)[0].c.lab;

  applyColors(prim, sec, oklabToSrgb(...accLab), duration);
}


// Accent is used as a button/highlight background with dark text — if the
// extracted colour is too dark or grey it renders as a black blob. Clamp it
// to a minimum brightness and saturation so accent UI stays visible.
function ensureVisibleAccent(c){
  let [r,g,b]=c.map(v=>Math.max(0,Math.min(255,Math.round(v))));
  const mx=Math.max(r,g,b),mn=Math.min(r,g,b);
  // Grey/black pixel cluster (no hue to work with) → fall back to default pink.
  if(mx<40||mx-mn<16)return [255,77,141];
  const luma=0.2126*r+0.7152*g+0.0722*b;
  const MIN_LUMA=110;
  if(luma<MIN_LUMA){
    const f=MIN_LUMA/Math.max(1,luma);
    // Scale up, then blend toward white for whatever the scale couldn't reach.
    r*=f;g*=f;b*=f;
    const over=Math.max(r,g,b)/255;
    if(over>1){r/=over;g/=over;b/=over;
      const luma2=0.2126*r+0.7152*g+0.0722*b;
      if(luma2<MIN_LUMA){const t=(MIN_LUMA-luma2)/(255-luma2);r+=(255-r)*t;g+=(255-g)*t;b+=(255-b)*t;}
    }
  }
  return [Math.round(r),Math.round(g),Math.round(b)];
}
function applyColors(prim,sec,acc,duration = 0.35){
  // A user-picked fixed accent is deliberate — don't second-guess it with the
  // visibility corrector (which would swap dark/grey picks for the default pink).
  if(prefs.accentMode==='fixed'){acc=hexRgb(prefs.fixedColor);}
  else acc=ensureVisibleAccent(acc);

  const stopTransition = () => {
    if(colorTransitionRAF){cancelAnimationFrame(colorTransitionRAF);colorTransitionRAF=null;}
  };

  if(duration <= 0.05){
    stopTransition();
    currentAppliedColors = { prim: [...prim], sec: [...sec], acc: [...acc] };
    writeColorsToDOM(prim, sec, acc);
    return;
  }

  const startPrim = [...currentAppliedColors.prim];
  const startSec = [...currentAppliedColors.sec];
  const startAcc = [...currentAppliedColors.acc];

  const startTime = performance.now();
  const endTime = startTime + duration * 1000;

  stopTransition();

  // rAF rather than setInterval(16): it aligns with the compositor and halts
  // entirely while the tab is hidden. Writes are further capped to ~30Hz because
  // each one invalidates style for every backdrop-filter surface in the app — at
  // a 12s crossfade a 60Hz loop meant ~750 full-document invalidations in a row.
  const MIN_STEP_MS = 33;
  let lastWrite = 0;
  const step = () => {
    const now = performance.now();
    if(now >= endTime){
      colorTransitionRAF = null;
      currentAppliedColors = { prim: [...prim], sec: [...sec], acc: [...acc] };
      writeColorsToDOM(prim, sec, acc); // final write also refreshes the favicon
      return;
    }
    colorTransitionRAF = requestAnimationFrame(step);
    if(now - lastWrite < MIN_STEP_MS) return;
    lastWrite = now;

    const t = (now - startTime) / (duration * 1000);
    const ease = t * t * (3 - 2 * t); // smoothstep curve

    const curPrim = interpolateColor(startPrim, prim, ease);
    const curSec = interpolateColor(startSec, sec, ease);
    const curAcc = interpolateColor(startAcc, acc, ease);

    currentAppliedColors = { prim: curPrim, sec: curSec, acc: curAcc };
    writeColorsToDOM(curPrim, curSec, curAcc, {favicon: false});
  };
  colorTransitionRAF = requestAnimationFrame(step);
}
function rgb(c){return `rgb(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])})`;}
function darken(c,f){return [c[0]*f,c[1]*f,c[2]*f];}
function hexRgb(h){h=h.replace('#','');return [parseInt(h.substr(0,2),16),parseInt(h.substr(2,2),16),parseInt(h.substr(4,2),16)];}
let vizColors=['#7a3cff','#3c2a6e','#ff4d8d'];

//=================== AUDIO PIPELINE ===================
let actx,srcNodes=new Map(),trackGains=new Map(),trackGainLevels=new Map(),analyser,eqFilters=[],gainNode,pannerNode;
const EQ_FREQS=[31,62,125,250,500,1000,2000,4000,8000,16000];
function initAudioGraph(){
  if(actx)return;
  actx=new (window.AudioContext||window.webkitAudioContext)();
  analyser=actx.createAnalyser();
  analyser.fftSize=2048;
  analyser.smoothingTimeConstant=0.38;
  gainNode=actx.createGain();
  gainNode.gain.value=playerMuted?0:volume;
  pannerNode=actx.createStereoPanner();
  audioEls.forEach(el=>{
    const src=actx.createMediaElementSource(el);
    const tg=actx.createGain();
    tg.gain.value=el===audio?1:0;
    src.connect(tg);
    srcNodes.set(el,src);
    trackGains.set(el,tg);
    trackGainLevels.set(el,tg.gain.value);
  });
  eqFilters=EQ_FREQS.map((f,i)=>{const b=actx.createBiquadFilter();
    b.type=i===0?'lowshelf':(i===EQ_FREQS.length-1?'highshelf':'peaking');
    b.frequency.value=f;b.Q.value=1;b.gain.value=eqSettings.enabled?eqSettings.bands[i]:0;return b;});
  // chain: each audio element -> track gain -> eq... -> master gain -> panner -> analyser -> dest
  trackGains.forEach(tg=>tg.connect(eqFilters[0]));
  for(let i=0;i<eqFilters.length-1;i++)eqFilters[i].connect(eqFilters[i+1]);
  eqFilters[eqFilters.length-1].connect(gainNode);
  gainNode.connect(pannerNode);pannerNode.connect(analyser);analyser.connect(actx.destination);
}
function applyEq(){if(!eqFilters.length)return;eqFilters.forEach((f,i)=>{f.gain.value=eqSettings.enabled?eqSettings.bands[i]:0;});}

//=================== VISUALIZER ===================
const vc=document.getElementById('vizCanvas'),vctx=vc.getContext('2d');
let particles=[];
let resizeTimer=null;
function resizeViz(){const dpr=Math.min(window.devicePixelRatio||1,2);vc.width=Math.round(innerWidth*dpr);vc.height=Math.round(innerHeight*dpr);}
resizeViz();
window.addEventListener('resize',()=>{
  if(resizeTimer)clearTimeout(resizeTimer);
  resizeTimer=setTimeout(resizeViz,150);
});
// Seed in canvas (device-pixel) space, not CSS pixels — on DPR>1 displays CSS
// coordinates would bunch all particles into the top-left quadrant.
for(let i=0;i<80;i++)particles.push({x:Math.random()*vc.width,y:Math.random()*vc.height,vx:0,vy:0,r:Math.random()*3+1});

let freqData,timeData;
let vizMetrics={bass:0,mid:0,treble:0,level:0,beat:0,peak:0,lastBeat:0};
function avgRange(data,start,end){
  if(!data||!data.length)return 0;
  start=Math.max(0,Math.min(data.length-1,start));
  end=Math.max(start+1,Math.min(data.length,end));
  let sum=0;for(let i=start;i<end;i++)sum+=data[i];
  return sum/(end-start)/255;
}
function updateVizMetrics(){
  const sens=(prefs.vizSensitivity??65)/65;
  if(!freqData){
    const idle=(Math.sin(Date.now()/240)+1)/2;
    vizMetrics={bass:idle*.35*sens,mid:idle*.25*sens,treble:idle*.2*sens,level:idle*.3*sens,beat:idle*.35*sens,peak:idle*.4*sens,lastBeat:vizMetrics.lastBeat||0};
    return vizMetrics;
  }
  const bass=Math.min(1,avgRange(freqData,1,18)*sens);
  const mid=Math.min(1,avgRange(freqData,18,92)*sens);
  const treble=Math.min(1,avgRange(freqData,92,260)*sens);
  const level=bass*.48+mid*.34+treble*.18;
  const rising=Math.max(0,bass-vizMetrics.bass);
  const beat=Math.min(1,rising*4.8+Math.max(0,level-vizMetrics.level)*2.4);
  const peak=Math.max(beat,vizMetrics.peak*.82);
  vizMetrics={
    bass:vizMetrics.bass*.42+bass*.58,
    mid:vizMetrics.mid*.5+mid*.5,
    treble:vizMetrics.treble*.55+treble*.45,
    level:vizMetrics.level*.45+level*.55,
    beat,
    peak,
    lastBeat:beat>.32?Date.now():vizMetrics.lastBeat
  };
  return vizMetrics;
}
// Enhanced visualizer renderer that draws a given mode into any 2d context.
let renderViz=function(ctx,w,h,mode,parts){
  if(!ctx||!w||!h)return;
  mode=normalizeVizMode(mode);
  mode=VIZ_RENDER_MODES[mode]??mode;
  if(!Array.isArray(parts))parts=[];
  const cx=w/2,cy=h/2,min=Math.min(w,h),now=Date.now();
  ctx.clearRect(0,0,w,h);
  let bass=0;
  if(analyser){
    if(!freqData){freqData=new Uint8Array(analyser.frequencyBinCount);timeData=new Uint8Array(analyser.fftSize);}
    analyser.getByteFrequencyData(freqData);analyser.getByteTimeDomainData(timeData);
    for(let i=0;i<20;i++)bass+=freqData[i]||0; bass/=20;
  }
  if(!isPlaying)bass=20+10*Math.sin(now/600);
  const m=updateVizMetrics();
  bass=Math.max(bass,m.bass*255);
  const beatBoost=1+m.peak*1.8;
  const c1=vizColors[0],c2=vizColors[2],c3=vizColors[1]||vizColors[0];
  const fv=i=>{
    const v=freqData?freqData[Math.abs(i)%freqData.length]:45+35*Math.sin(i+now/360);
    return Math.min(255,v*(1+m.peak*.75)+m.beat*42);
  };
  const tv=i=>{
    const v=timeData?(timeData[Math.abs(i)%timeData.length]-128)/128:Math.sin(i/8+now/400)*0.4;
    return v*(1+m.peak*.7);
  };
  const bin=(i,count)=>{
    if(!freqData)return (45+35*Math.sin(i*0.7+now/360))/255;
    const start=Math.floor(i/count*freqData.length);
    const end=Math.max(start+1,Math.floor((i+1)/count*freqData.length));
    let sum=0;for(let j=start;j<end;j++)sum+=freqData[j]||0;
    return Math.min(1,(sum/(end-start))/255*(1+m.peak*.65)+m.beat*.18);
  };
  ctx.globalAlpha=1;ctx.shadowBlur=0;ctx.lineCap='butt';
  if(m.peak>.04){
    ctx.save();
    ctx.globalAlpha=Math.min(0.32,m.peak*0.45);
    const glow=ctx.createRadialGradient(cx,cy,0,cx,cy,min*(0.28+m.peak*0.28));
    glow.addColorStop(0,c2);glow.addColorStop(1,'rgba(255,255,255,0)');
    ctx.fillStyle=glow;ctx.fillRect(0,0,w,h);ctx.restore();
  }
  if(mode===0){
    const rad=min/5+bass*beatBoost;ctx.beginPath();
    for(let i=0;i<=180;i++){const a=i/180*Math.PI*2,r=rad+tv(i)*60,x=cx+Math.cos(a)*r,y=cy+Math.sin(a)*r;i?ctx.lineTo(x,y):ctx.moveTo(x,y);}
    ctx.closePath();ctx.strokeStyle=c2;ctx.lineWidth=3;ctx.stroke();
  }else if(mode===1){
    for(let i=0;i<64;i++){const a=i/64*Math.PI*2,v=fv(i*2)*beatBoost,r1=min/6,r2=r1+v;ctx.strokeStyle=i%2?c1:c2;ctx.lineWidth=4+m.peak*5;ctx.beginPath();ctx.moveTo(cx+Math.cos(a)*r1,cy+Math.sin(a)*r1);ctx.lineTo(cx+Math.cos(a)*r2,cy+Math.sin(a)*r2);ctx.stroke();}
  }else if(mode===2){
    parts.forEach((p,i)=>{const f=fv(i)/255;p.vx+=(Math.random()-0.5)*f*(2+m.peak*4);p.vy+=(Math.random()-0.5)*f*(2+m.peak*4);p.vx*=0.95;p.vy*=0.95;p.x+=p.vx;p.y+=p.vy;if(p.x<0)p.x=w;if(p.x>w)p.x=0;if(p.y<0)p.y=h;if(p.y>h)p.y=0;ctx.fillStyle=i%2?c1:c2;ctx.beginPath();ctx.arc(p.x,p.y,p.r+f*3+m.peak*5,0,7);ctx.fill();});
  }else if(mode===3){
    for(let layer=0;layer<3;layer++){ctx.beginPath();for(let x=0;x<=w;x+=8){const amp=fv(Math.floor(x/w*64))*0.6+20,y=cy+Math.sin(x/120+now/700+layer)*amp*(layer+1)*0.5;x?ctx.lineTo(x,y):ctx.moveTo(x,y);}ctx.strokeStyle=layer%2?c1:c2;ctx.lineWidth=2.5;ctx.globalAlpha=0.6;ctx.stroke();}ctx.globalAlpha=1;
  }else if(mode===4){
    const n=freqData?freqData.length:64,bw=w/n;for(let i=0;i<n;i++){const v=fv(i)*1.5,g=ctx.createLinearGradient(0,cy,0,cy-v);g.addColorStop(0,c1);g.addColorStop(1,c2);ctx.fillStyle=g;ctx.fillRect(cx+i*bw/2,cy-v,bw/2-1,v);ctx.fillRect(cx+i*bw/2,cy,bw/2-1,v);ctx.fillRect(cx-i*bw/2-bw/2,cy-v,bw/2-1,v);ctx.fillRect(cx-i*bw/2-bw/2,cy,bw/2-1,v);}
  }else if(mode===5){
    for(let r=0;r<8;r++){const e=fv(r*8)/255,rad=min/14*(r+1)+e*70+bass*0.4+m.peak*45;ctx.beginPath();ctx.arc(cx,cy,rad,0,7);ctx.strokeStyle=r%2?c1:c2;ctx.globalAlpha=0.18+e*0.7+m.peak*.25;ctx.lineWidth=2+e*5+m.peak*6;ctx.stroke();}ctx.globalAlpha=1;
  }else if(mode===6){
    for(let i=0;i<80;i++){const a=i/80*Math.PI*2+now/2600,v=fv(i*3),r1=min/10,r2=r1+v*1.6+bass*0.3,g=ctx.createLinearGradient(cx+Math.cos(a)*r1,cy+Math.sin(a)*r1,cx+Math.cos(a)*r2,cy+Math.sin(a)*r2);g.addColorStop(0,c2);g.addColorStop(1,c1);ctx.strokeStyle=g;ctx.lineWidth=2.5;ctx.lineCap='round';ctx.beginPath();ctx.moveTo(cx+Math.cos(a)*r1,cy+Math.sin(a)*r1);ctx.lineTo(cx+Math.cos(a)*r2,cy+Math.sin(a)*r2);ctx.stroke();}ctx.lineCap='butt';
  }else if(mode===7){
    const t=now/500,steps=70,amp=h/6;for(let i=0;i<=steps;i++){const x=i/steps*w,d=fv(Math.floor(i/steps*64))/255,ph=i/steps*Math.PI*4+t,y1=cy+Math.sin(ph)*amp*(0.5+d),y2=cy+Math.sin(ph+Math.PI)*amp*(0.5+d);if(i%3===0){ctx.strokeStyle='rgba(255,255,255,0.18)';ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(x,y1);ctx.lineTo(x,y2);ctx.stroke();}ctx.fillStyle=c1;ctx.beginPath();ctx.arc(x,y1,3+d*4,0,7);ctx.fill();ctx.fillStyle=c2;ctx.beginPath();ctx.arc(x,y2,3+d*4,0,7);ctx.fill();}
  }else if(mode===8){
    const n=72,bw=w/n;for(let i=0;i<n;i++){const v=fv(i)*2.2,g=ctx.createLinearGradient(0,h,0,h-v);g.addColorStop(0,c1);g.addColorStop(1,c2);ctx.fillStyle=g;ctx.fillRect(i*bw,h-v,bw-2,v);ctx.fillStyle=c2;ctx.globalAlpha=0.8;ctx.beginPath();ctx.arc(i*bw+(bw-2)/2,h-v-4,2.5,0,7);ctx.fill();}ctx.globalAlpha=1;
  }else if(mode===9){
    const gap=46,t=now/600;for(let gx=gap/2;gx<w;gx+=gap){for(let gy=gap/2;gy<h;gy+=gap){const dist=Math.hypot(gx-cx,gy-cy),e=fv(Math.floor(dist/Math.max(w,h)*64))/255,wave=Math.sin(dist/60-t)*0.5+0.5,sz=1.5+e*8*wave+bass*0.05;ctx.fillStyle=(Math.floor(dist/gap)%2)?c1:c2;ctx.globalAlpha=0.3+e*0.7*wave;ctx.beginPath();ctx.arc(gx,gy,sz,0,7);ctx.fill();}}ctx.globalAlpha=1;
  }else if(mode===10){
    const t=now/900;for(let i=0;i<90;i++){const v=fv(i*5),lane=0.34+(i%5)*0.08,a=t*0.6+i*0.42+v/220;ctx.fillStyle=i%2?c1:c2;ctx.globalAlpha=0.25+v/360;ctx.beginPath();ctx.arc(cx+Math.cos(a)*w*lane*0.55,cy+Math.sin(a*1.3)*h*lane*0.38,1.4+v/55,0,7);ctx.fill();}ctx.globalAlpha=1;
  }else if(mode===11){
    const t=now/700;for(let r=14;r>0;r--){const p=r/14,e=fv(Math.floor(p*64))/255,rad=min*(0.04+p*0.48)+e*55;ctx.save();ctx.translate(cx,cy);ctx.rotate(t*0.12+r*0.18);ctx.strokeStyle=r%2?c1:c2;ctx.globalAlpha=0.12+e*0.55;ctx.lineWidth=1+e*5;ctx.strokeRect(-rad,-rad*0.62,rad*2,rad*1.24);ctx.restore();}ctx.globalAlpha=1;
  }else if(mode===12){
    const t=now/650;for(let b=0;b<6;b++){ctx.beginPath();for(let x=0;x<=w;x+=10){const e=fv(Math.floor(x/w*64))/255,y=cy+Math.sin(x/90+t+b)*h*0.08*(b-2.5)+Math.cos(x/55+t*0.7)*e*110;x?ctx.lineTo(x,y):ctx.moveTo(x,y);}ctx.strokeStyle=b%2?c1:c2;ctx.globalAlpha=0.38;ctx.lineWidth=5;ctx.lineCap='round';ctx.stroke();}ctx.globalAlpha=1;ctx.lineCap='butt';
  }else if(mode===13){
    const n=72,bw=w/n;for(let i=0;i<n;i++){const e=fv(i*2)/255,bh=h*(0.08+e*0.55);ctx.fillStyle=i%2?c1:c2;ctx.globalAlpha=0.65;ctx.fillRect(i*bw,h-bh,bw-2,bh);ctx.fillStyle='rgba(255,255,255,0.22)';ctx.fillRect(i*bw+2,h-bh+10,bw/3,Math.max(4,bh*0.08));}ctx.globalAlpha=1;
  }else if(mode===14){
    const petals=18,t=now/900;ctx.beginPath();for(let i=0;i<=360;i++){const a=i/360*Math.PI*2,e=fv(Math.floor(i/360*64))/255,r=min*0.15+Math.sin(a*petals+t)*min*0.06+bass*0.45+e*90,x=cx+Math.cos(a)*r,y=cy+Math.sin(a)*r;i?ctx.lineTo(x,y):ctx.moveTo(x,y);}ctx.closePath();ctx.strokeStyle=c2;ctx.lineWidth=3;ctx.stroke();ctx.fillStyle=c1;ctx.globalAlpha=0.12;ctx.fill();ctx.globalAlpha=1;
  }else if(mode===15){
    const rows=9,t=now/800;for(let row=0;row<rows;row++){const y0=h*(0.18+row*0.08);ctx.beginPath();for(let x=0;x<=w;x+=12){const e=fv(Math.floor(x/w*64))/255,y=y0+Math.sin(x/95+t+row)*32*e+row*bass*0.08;x?ctx.lineTo(x,y):ctx.moveTo(x,y);}ctx.strokeStyle=row%2?c1:c2;ctx.globalAlpha=0.18+row/rows*0.45;ctx.lineWidth=2;ctx.stroke();}ctx.globalAlpha=1;
  }else if(mode===16){
    parts.forEach((p,i)=>{const f=fv(i)/255;p.vx+=(cx-p.x)*0.00008+(Math.random()-0.5)*f;p.vy+=(cy-p.y)*0.00008+(Math.random()-0.5)*f;p.x+=p.vx;p.y+=p.vy;p.vx*=0.985;p.vy*=0.985;if(Math.hypot(p.x-cx,p.y-cy)<18||p.x<0||p.x>w||p.y<0||p.y>h){p.x=Math.random()*w;p.y=Math.random()*h;p.vx=0;p.vy=0;}ctx.strokeStyle=i%2?c1:c2;ctx.globalAlpha=0.18+f*0.55;ctx.lineWidth=1+f*3;ctx.beginPath();ctx.moveTo(p.x,p.y);ctx.lineTo(p.x-p.vx*14,p.y-p.vy*14);ctx.stroke();});ctx.globalAlpha=1;
  }else if(mode===17){
    const n=96,t=now/1600;for(let i=0;i<n;i++){const a=-Math.PI*0.85+i/n*Math.PI*1.7,e=fv(i*2)/255,len=min*0.18+e*min*0.42;ctx.strokeStyle=i%3===0?c1:(i%3===1?c2:'rgba(255,255,255,0.7)');ctx.globalAlpha=0.18+e*0.7;ctx.lineWidth=2+e*4;ctx.beginPath();ctx.moveTo(cx,cy+h*0.26);ctx.lineTo(cx+Math.cos(a+t*0.05)*len,cy+h*0.26+Math.sin(a+t*0.05)*len);ctx.stroke();}ctx.globalAlpha=1;
  }else if(mode===18){
    ctx.beginPath();for(let x=0;x<=w;x+=6){const v=tv(Math.floor(x/w*128)),spike=(x%180>82&&x%180<98)?Math.sin((x%180-82)/16*Math.PI)*bass*1.2:0,y=cy+v*80-spike;x?ctx.lineTo(x,y):ctx.moveTo(x,y);}ctx.strokeStyle=c2;ctx.lineWidth=3;ctx.shadowColor=c2;ctx.shadowBlur=18;ctx.stroke();ctx.shadowBlur=0;
  }else if(mode===19){
    const n=180,t=now/1000;for(let i=0;i<n;i++){const p=i/n,e=fv(i)/255,a=p*Math.PI*10+t*0.22,r=p*min*0.48+e*45;ctx.fillStyle=i%2?c1:c2;ctx.globalAlpha=0.2+e*0.7;ctx.beginPath();ctx.arc(cx+Math.cos(a)*r,cy+Math.sin(a)*r,1.5+e*4,0,7);ctx.fill();}ctx.globalAlpha=1;
  }else if(mode===20){
    for(let i=0;i<12;i++){const e=fv(i*7)/255,rad=min*(0.08+i*0.035)+bass*0.45+e*80;ctx.beginPath();ctx.arc(cx,cy,rad,0,7);ctx.strokeStyle=i%2?c1:c2;ctx.globalAlpha=0.12+e*0.6;ctx.lineWidth=2+e*8+m.peak*6;ctx.shadowColor=i%2?c1:c2;ctx.shadowBlur=18+e*18;ctx.stroke();}ctx.globalAlpha=1;ctx.shadowBlur=0;
  }else if(mode===21){
    const cols=80,t=now/420;for(let i=0;i<cols;i++){const x=i/cols*w,e=fv(i*4)/255,y=(t*(0.4+e)+i*23)%h,len=18+e*h*0.28;const g=ctx.createLinearGradient(x,y,x,y+len);g.addColorStop(0,'rgba(255,255,255,0)');g.addColorStop(0.45,i%2?c1:c2);g.addColorStop(1,'rgba(255,255,255,0)');ctx.strokeStyle=g;ctx.globalAlpha=0.28+e*0.55;ctx.lineWidth=1+e*3;ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(x,y+len);ctx.stroke();}ctx.globalAlpha=1;
  }else if(mode===22){
    const bars=72,t=now/1100;for(let i=0;i<bars;i++){const e=fv(i*3)/255,a=i/bars*Math.PI*2+t*0.18,r=min*(0.13+e*0.22),len=min*0.12+e*min*0.34;ctx.save();ctx.translate(cx+Math.cos(a)*r,cy+Math.sin(a)*r);ctx.rotate(a+Math.PI/2);ctx.fillStyle=i%2?c1:c2;ctx.globalAlpha=0.35+e*0.6;ctx.fillRect(-2,-len/2,4+e*8,len);ctx.restore();}ctx.globalAlpha=1;
  }else if(mode===23){
    const rays=64,t=now/900;for(let i=0;i<rays;i++){const e=fv(i*5)/255,a=i/rays*Math.PI*2+t*0.12,inner=min*(0.12+e*0.08),outer=inner+min*(0.12+e*0.38)+m.peak*80;ctx.strokeStyle=i%2?c1:c2;ctx.globalAlpha=0.18+e*0.72;ctx.lineWidth=1+e*7;ctx.lineCap='round';ctx.beginPath();ctx.moveTo(cx+Math.cos(a)*inner,cy+Math.sin(a)*inner);ctx.lineTo(cx+Math.cos(a)*outer,cy+Math.sin(a)*outer);ctx.stroke();}ctx.globalAlpha=1;ctx.lineCap='butt';
  }else if(mode===24){
    parts.forEach((p,i)=>{const e=fv(i*2)/255,dx=p.x-cx,dy=p.y-cy,dist=Math.max(20,Math.hypot(dx,dy)),spin=0.002+e*0.012;p.vx+=(-dy/dist)*spin*28+(Math.random()-0.5)*e*0.5;p.vy+=(dx/dist)*spin*28+(Math.random()-0.5)*e*0.5;p.vx*=0.97;p.vy*=0.97;p.x+=p.vx;p.y+=p.vy;if(p.x<0||p.x>w||p.y<0||p.y>h){p.x=cx+(Math.random()-0.5)*min*0.35;p.y=cy+(Math.random()-0.5)*min*0.35;p.vx=p.vy=0;}ctx.fillStyle=i%2?c1:c2;ctx.globalAlpha=0.16+e*0.6;ctx.beginPath();ctx.arc(p.x,p.y,1.2+e*5,0,7);ctx.fill();});ctx.globalAlpha=1;
  }else if(mode===25){
    const step=44,t=now/1000;ctx.lineWidth=1.2;for(let x=-step;x<w+step;x+=step){for(let y=-step;y<h+step;y+=step){const e=fv(Math.floor((x+y+t)%128))/255,off=Math.sin((x+y)/120+t)*18*e;ctx.strokeStyle=(Math.floor((x+y)/step)%2)?c1:c2;ctx.globalAlpha=0.12+e*0.5;ctx.strokeRect(x+off,y-off,step*0.62+e*18,step*0.62+e*18);}}ctx.globalAlpha=1;
  }else if(mode===26){
    const t=now/780;for(let i=0;i<18;i++){const e=fv(i*9)/255,rad=(i+1)*min/42+e*70+m.peak*45;ctx.beginPath();for(let a=0;a<=Math.PI*2+0.05;a+=0.06){const wob=Math.sin(a*6+t+i)*e*24,x=cx+Math.cos(a)*(rad+wob),y=cy+Math.sin(a)*(rad+wob);a?ctx.lineTo(x,y):ctx.moveTo(x,y);}ctx.closePath();ctx.strokeStyle=i%2?c1:c2;ctx.globalAlpha=0.1+e*0.58;ctx.lineWidth=1.5+e*4;ctx.stroke();}ctx.globalAlpha=1;
  }else if(mode===27){
    const cols=34,rows=18,cell=Math.max(w/cols,h/rows);for(let y=0;y<rows;y++){for(let x=0;x<cols;x++){const i=y*cols+x,e=fv(i)/255,size=cell*(0.12+e*0.75);ctx.fillStyle=(x+y)%2?c1:c2;ctx.globalAlpha=0.08+e*0.62;ctx.fillRect(x*w/cols+(w/cols-size)/2,y*h/rows+(h/rows-size)/2,size,size);}}ctx.globalAlpha=1;
  }else if(mode===28){
    const n=56,t=now/1200;for(let i=0;i<n;i++){const e=fv(i*4)/255,a=i/n*Math.PI*2+t*(0.12+e*0.1),r=min*(0.18+0.22*Math.sin(i*0.7+t)+e*0.18);ctx.fillStyle=i%2?c1:c2;ctx.globalAlpha=0.22+e*0.68;ctx.beginPath();ctx.arc(cx+Math.cos(a)*r,cy+Math.sin(a)*r,2+e*7,0,7);ctx.fill();if(i%4===0){ctx.strokeStyle='rgba(255,255,255,0.18)';ctx.beginPath();ctx.moveTo(cx,cy);ctx.lineTo(cx+Math.cos(a)*r,cy+Math.sin(a)*r);ctx.stroke();}}ctx.globalAlpha=1;
  }else if(mode===29){
    for(let i=0;i<18;i++){const e=fv(i*8)/255,y=h*(i+1)/19,amp=40+e*160;ctx.beginPath();for(let x=0;x<=w;x+=8){const yy=y+Math.sin(x/55+now/220+i)*amp*(0.15+e*0.55);x?ctx.lineTo(x,yy):ctx.moveTo(x,yy);}ctx.strokeStyle=i%2?c1:c2;ctx.globalAlpha=0.16+e*0.55;ctx.lineWidth=1+e*5;ctx.stroke();}ctx.globalAlpha=1;
  }else if(mode===30){
    const bars=34,gap=w/(bars+6),t=now/900;
    for(let i=0;i<bars;i++){
      const e=bin(i,bars),x=gap*(i+3),bh=h*(0.08+e*0.66)*(1+m.peak*.24),y=h-bh-h*.1;
      const g=ctx.createLinearGradient(x,y,x,y+bh);
      g.addColorStop(0,c2);g.addColorStop(.5,c1);g.addColorStop(1,c3);
      ctx.fillStyle=g;ctx.shadowColor=i%2?c1:c2;ctx.shadowBlur=12+e*18;
      ctx.fillRect(x-gap*.34,y,gap*.56,bh);
      ctx.fillStyle='rgba(255,255,255,0.28)';
      ctx.fillRect(x-gap*.34,y+Math.sin(t+i)*4,gap*.56,2+e*3);
    }
  }else if(mode===31){
    const rings=2,rays=78,t=now/1300,base=min*(0.12+m.bass*.08);
    for(let ring=0;ring<rings;ring++){
      for(let i=0;i<rays;i++){
        const e=bin(i,rays),a=i/rays*Math.PI*2+t*(ring?-.18:.22),r1=base+ring*min*.055,r2=r1+min*(.06+e*.26)+m.peak*45;
        ctx.strokeStyle=i%3===0?c3:(i%2?c1:c2);ctx.globalAlpha=.18+e*.7;ctx.lineWidth=1.5+e*4;ctx.lineCap='round';
        ctx.beginPath();ctx.moveTo(cx+Math.cos(a)*r1,cy+Math.sin(a)*r1);ctx.lineTo(cx+Math.cos(a)*r2,cy+Math.sin(a)*r2);ctx.stroke();
      }
    }
    ctx.globalAlpha=1;ctx.lineCap='butt';ctx.shadowColor=c2;ctx.shadowBlur=18;ctx.strokeStyle=c2;ctx.lineWidth=2;ctx.beginPath();ctx.arc(cx,cy,base*(.75+m.level*.5),0,7);ctx.stroke();ctx.shadowBlur=0;
  }else if(mode===32){
    parts.forEach((p,i)=>{
      const e=bin(i%64,64),a=Math.atan2(p.y-cy,p.x-cx),pull=.0018+m.bass*.006;
      p.vx+=(cx-p.x)*pull+(Math.cos(a+i)*0.22+(Math.random()-.5))*e*(1.5+m.peak*3);
      p.vy+=(cy-p.y)*pull+(Math.sin(a-i)*0.22+(Math.random()-.5))*e*(1.5+m.peak*3);
      p.vx*=.94;p.vy*=.94;p.x+=p.vx;p.y+=p.vy;
      if(Math.hypot(p.x-cx,p.y-cy)<18||p.x<0||p.x>w||p.y<0||p.y>h){p.x=cx+(Math.random()-.5)*min*.72;p.y=cy+(Math.random()-.5)*min*.72;p.vx=p.vy=0;}
      ctx.fillStyle=i%3===0?c3:(i%2?c1:c2);ctx.globalAlpha=.2+e*.68;ctx.shadowColor=ctx.fillStyle;ctx.shadowBlur=10+e*14;
      ctx.beginPath();ctx.arc(p.x,p.y,1.4+e*5+m.peak*4,0,7);ctx.fill();
    });
    ctx.globalAlpha=1;ctx.shadowBlur=0;
  }else if(mode===33){
    const bars=44,gap=w/bars;
    for(let i=0;i<bars;i++){
      const e=bin(i,bars),x=i*gap+gap*.5,bh=h*(.05+e*.38)*(1+m.peak*.4);
      ctx.strokeStyle=i%2?c1:c2;ctx.globalAlpha=.28+e*.68;ctx.lineWidth=Math.max(2,gap*.42);ctx.shadowColor=ctx.strokeStyle;ctx.shadowBlur=8+e*14;ctx.lineCap='round';
      ctx.beginPath();ctx.moveTo(x,cy-bh);ctx.lineTo(x,cy+bh);ctx.stroke();
      if(i%4===0){ctx.strokeStyle='rgba(255,255,255,.22)';ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(x,cy-bh-h*.08);ctx.lineTo(x,cy+bh+h*.08);ctx.stroke();}
    }
    ctx.globalAlpha=1;ctx.shadowBlur=0;ctx.lineCap='butt';
  }else if(mode===34){
    for(let layer=0;layer<5;layer++){
      ctx.beginPath();ctx.moveTo(0,h);
      for(let x=0;x<=w;x+=10){
        const idx=Math.floor(x/w*48),e=bin((idx+layer*7)%48,48),wave=Math.abs(Math.sin(x*.018+now/900+layer*.75));
        const y=h*(.86-layer*.105)-wave*h*(.08+e*.18)-m.peak*layer*8;
        ctx.lineTo(x,y);
      }
      ctx.lineTo(w,h);ctx.closePath();ctx.fillStyle=layer%3===0?c3:(layer%2?c1:c2);ctx.globalAlpha=.18+layer*.075;ctx.fill();
    }
    ctx.globalAlpha=1;
  }else if(mode===35){
    const bars=46,gap=w/bars;
    for(let i=0;i<bars;i++){
      const e=bin(i,bars),bh=h*(.08+e*.62),x=i*gap+gap*.12;
      const g=ctx.createLinearGradient(0,h-bh,0,h);
      g.addColorStop(0,i%2?c2:c1);g.addColorStop(1,c3);
      ctx.fillStyle=g;ctx.globalAlpha=.68;ctx.shadowColor=i%2?c2:c1;ctx.shadowBlur=8+e*12;ctx.fillRect(x,h-bh,gap*.72,bh);
      ctx.fillStyle='rgba(255,255,255,.22)';ctx.shadowBlur=0;
      for(let y=h-bh+12;y<h-10;y+=18)ctx.fillRect(x+gap*.2,y,gap*.22,3);
    }
    ctx.globalAlpha=1;
  }else if(mode===36){
    const slices=36,t=now/760;
    for(let i=0;i<slices;i++){
      const e=bin(i,slices),y=i/slices*h,sw=w*(.1+e*.72),x=(Math.sin(t+i*.54)*.5+.5)*(w-sw);
      ctx.fillStyle=i%3===0?c3:(i%2?c1:c2);ctx.globalAlpha=.24+e*.58;ctx.shadowColor=ctx.fillStyle;ctx.shadowBlur=6+e*10;
      ctx.fillRect(x,y,sw,Math.max(2,h/slices*.58));
    }
    ctx.fillStyle='rgba(255,255,255,.2)';ctx.shadowBlur=0;
    for(let i=0;i<10;i++)ctx.fillRect((Math.sin(now/400+i)*.5+.5)*w,(i/10*h+now/18)%h,w*(.05+bin(i,10)*.22),1);
    ctx.globalAlpha=1;
  }else if(mode===37){
    const bars=28,gap=w/(bars+5),t=now/820;
    for(let i=0;i<bars;i++){
      const e=bin(i,bars),x=gap*(i+2.5),segments=5+Math.floor(e*8),segH=h*.045,top=h-h*.12-segments*segH;
      for(let s=0;s<segments;s++){
        ctx.fillStyle=s%3===0?c3:(i%2?c1:c2);ctx.globalAlpha=.22+s/segments*.58;ctx.shadowColor=ctx.fillStyle;ctx.shadowBlur=8;
        ctx.fillRect(x-gap*.3,top+s*segH+Math.sin(t+i)*2,gap*.58,segH*.72);
      }
    }
    ctx.globalAlpha=.55;ctx.lineWidth=2;ctx.strokeStyle=c2;ctx.shadowColor=c2;ctx.shadowBlur=14;ctx.beginPath();
    for(let x=0;x<=w;x+=8){const y=h*.26+Math.sin(x*.025+now/680)*h*(.04+m.level*.06);x?ctx.lineTo(x,y):ctx.moveTo(x,y);}
    ctx.stroke();ctx.globalAlpha=1;ctx.shadowBlur=0;
  }else{
    for(let i=0;i<18;i++){const e=fv(i*8)/255,y=h*(i+1)/19,amp=40+e*160;ctx.beginPath();for(let x=0;x<=w;x+=8){const yy=y+Math.sin(x/55+now/220+i)*amp*(0.15+e*0.55);x?ctx.lineTo(x,yy):ctx.moveTo(x,yy);}ctx.strokeStyle=i%2?c1:c2;ctx.globalAlpha=0.16+e*0.55;ctx.lineWidth=1+e*5;ctx.stroke();}ctx.globalAlpha=1;
  }
  ctx.globalAlpha=1;
  ctx.shadowBlur=0;
  ctx.lineCap='butt';
  ctx.lineWidth=1;
};
let vizPaused=false;
document.addEventListener('visibilitychange',()=>{
  vizPaused=document.visibilityState==='hidden';
  if(!vizPaused)startVizLoop();
});
let vizFrameCount=0;
let vizRAF=null;
// The orbs are 70–90vw squares carrying filter:blur(140px) and
// mix-blend-mode:screen, so every write to their transform/opacity makes the
// compositor re-rasterize a very large blurred layer. Their motion is slow
// (sine periods of 4–7s), so an ~12Hz update is visually indistinguishable from
// 60Hz at a fifth of the cost; a short CSS transform transition (see .ambient-orb)
// smooths the interval between steps. Element lookups are cached too — this used
// to run three querySelector calls per frame.
let _orbEls = null, _orbLastAt = 0;
const ORB_STEP_MS = 80;
function updateAmbientOrbs() {
  const now = Date.now();
  if (now - _orbLastAt < ORB_STEP_MS) return;
  _orbLastAt = now;

  if (!_orbEls) {
    const a = document.querySelector('.orb1');
    const b = document.querySelector('.orb2');
    const c = document.querySelector('.orb3');
    if (!a || !b || !c) return;
    _orbEls = [a, b, c];
  }
  const [o1, o2, o3] = _orbEls;

  const bass = vizMetrics.bass || 0;
  const treble = vizMetrics.treble || 0;
  const beat = vizMetrics.beat || 0;
  const peak = vizMetrics.peak || 0;

  const x1 = Math.sin(now / 5000) * 80;
  const y1 = Math.cos(now / 4000) * 80;
  const s1 = 1 + bass * 0.15 + peak * 0.1;
  
  const x2 = Math.cos(now / 6000) * 100;
  const y2 = Math.sin(now / 4500) * 100;
  const s2 = 1 + beat * 0.18 + peak * 0.08;
  
  const x3 = Math.sin(now / 7000) * 60;
  const y3 = Math.cos(now / 5500) * 60;
  const s3 = 1 + treble * 0.12 + peak * 0.05;
  
  o1.style.transform = `translate(${x1}px, ${y1}px) scale(${s1})`;
  o2.style.transform = `translate(${x2}px, ${y2}px) scale(${s2})`;
  o3.style.transform = `translate(${x3}px, ${y3}px) scale(${s3})`;
  
  o1.style.opacity = 0.25 + peak * 0.12;
  o2.style.opacity = 0.22 + beat * 0.15;
  o3.style.opacity = 0.20 + treble * 0.10;
}

let lastFaviconUpdate = 0;
let faviconIsLive = false;
// Cache the accent colour so we don't trigger a style recalc every frame.
let _accentCache=null,_accentCacheAt=0;
function getAccent(){ const now=Date.now(); if(_accentCache&&now-_accentCacheAt<1500)return _accentCache; _accentCache=(getComputedStyle(document.documentElement).getPropertyValue('--color-accent').trim())||'#ff4d8d'; _accentCacheAt=now; return _accentCache; }
function updateFaviconVisualizer() {
  const link = document.querySelector('link[rel="icon"]');
  if (!link) return;
  
  if (!isPlaying) {
    if (faviconIsLive) {
      faviconIsLive = false;
      const acc = getAccent();
      const faviconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="${acc}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12c2.5-4 5-4 7.5 0s5 4 7.5 0 5-4 7.5 0"/></svg>`;
      link.href = 'data:image/svg+xml;utf8,' + encodeURIComponent(faviconSvg);
    }
    return;
  }
  
  const now = Date.now();
  if (now - lastFaviconUpdate < 250) return; // 4fps — live favicon is decorative, avoid per-frame cost
  lastFaviconUpdate = now;
  faviconIsLive = true;
  
  const acc = getAccent();
  const bass = avgRange(freqData, 1, 15);
  const mid = avgRange(freqData, 15, 80);
  const treble = avgRange(freqData, 80, 250);
  const t = now / 150;
  let d = 'M2 12';
  for (let x = 2; x <= 30; x += 2) {
    const px = x / 32 * 28 + 2;
    let amp = bass * 12;
    if (x < 16) amp = bass * 12 + (mid * 10 - bass * 12) * (x / 16);
    else amp = mid * 10 + (treble * 8 - mid * 10) * ((x - 16) / 16);
    const env = Math.sin((x / 32) * Math.PI);
    const y = 16 + Math.sin(x * 0.24 - t) * Math.max(1.5, amp) * env;
    d += ' L' + px.toFixed(1) + ' ' + y.toFixed(1);
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" fill="none" stroke="${acc}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;
  link.href = 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
}

function drawViz(){
  vizRAF=null;
  // Tab hidden: stop the loop entirely — visibilitychange restarts it.
  if(vizPaused)return;
  // Skip frames when idle (not playing) to save CPU — render every 4th frame
  vizFrameCount++;
  if(!isPlaying&&vizFrameCount%4!==0){startVizLoop();return;}
  // Fullscreen lyrics is opaque and has its own visualizer — skip the (bigger)
  // main canvas render while it's open; keep orbs/progress/favicon running.
  const _lyrOpen=document.getElementById('lyricsView')?.classList.contains('show');
  if(!_lyrOpen)renderViz(vctx,vc.width,vc.height,vizMode,particles);
  updateAmbientOrbs();
  drawProgressCanvas();
  updateFaviconVisualizer();
  startVizLoop();
}
function startVizLoop(){
  if(vizRAF)return;
  vizRAF=requestAnimationFrame(drawViz);
}
startVizLoop();

//=================== LYRICS VIEW DEDICATED VISUALIZER ===================
const lyrVc=document.getElementById('lyricsVizCanvas');
const lyrVctx=lyrVc?lyrVc.getContext('2d'):null;
let lyrParticles=[];
let lyrVizRAF=null;
function resizeLyricsViz(){
  if(!lyrVc)return;
  lyrVc.width=innerWidth;
  lyrVc.height=innerHeight;
  lyrParticles=[];
  for(let i=0;i<160;i++)lyrParticles.push({x:Math.random()*innerWidth,y:Math.random()*innerHeight,vx:0,vy:0,r:Math.random()*3+1});
  // Re-fitting is only observable while the view is open, and it is the expensive
  // half of this function — loadLyricsView() fits again whenever the view opens.
  if(document.getElementById('lyricsView')?.classList.contains('show'))fitLyricsText({force:true});
}
let lyrResizeTimer=null;
resizeLyricsViz();
// Debounced to match resizeViz above. fitLyricsText() forces a getComputedStyle
// plus two getBoundingClientRect calls per lyric line, so running this on every
// resize event of a window drag stalled the main thread for the whole drag.
window.addEventListener('resize',()=>{
  if(lyrResizeTimer)clearTimeout(lyrResizeTimer);
  lyrResizeTimer=setTimeout(resizeLyricsViz,150);
});
function drawLyricsViz(){
  if(!lyrVc)return;
  if(!document.getElementById('lyricsView').classList.contains('show')){lyrVizRAF=null;return;}
  renderViz(lyrVctx,lyrVc.width,lyrVc.height,vizMode,lyrParticles);
  lyrVizRAF=requestAnimationFrame(drawLyricsViz);
}
function startLyricsViz(){
  if(!lyrVizRAF&&document.getElementById('lyricsView').classList.contains('show')){
    drawLyricsViz();
  }
}
function stopLyricsViz(){
  if(lyrVizRAF){cancelAnimationFrame(lyrVizRAF);lyrVizRAF=null;}
  if(lyrVctx)lyrVctx.clearRect(0,0,lyrVc.width,lyrVc.height);
}
// Dedicated 60Hz lyric sync loop — independent of the visualizer, so line
// changes and word karaoke track the audio clock in realtime with no lag,
// regardless of the Viz toggle.
let lyrSyncRAF=null;
// Vocal-intensity emphasis: sample the treble band (vocal presence) each frame,
// smooth it, and expose it as --emph on #lyricsView. High-pitch moments make
// the active word tremble slightly and glow brighter (see .emph CSS).
let emphLevel=0;
function updateLyricsEmph(lv){
  if(!analyser||!isPlaying){if(emphLevel>0){emphLevel=0;lv.style.setProperty('--emph','0');lv.classList.remove('emph');}return;}
  if(!freqData){freqData=new Uint8Array(analyser.frequencyBinCount);timeData=new Uint8Array(analyser.fftSize);}
  analyser.getByteFrequencyData(freqData);
  const hi=Math.min(1,avgRange(freqData,92,260)*3.4);
  // fast attack, slow release so held high notes stay lit
  emphLevel+= (hi>emphLevel? (hi-emphLevel)*0.35 : (hi-emphLevel)*0.06);
  lv.style.setProperty('--emph',emphLevel.toFixed(3));
  lv.classList.toggle('emph',emphLevel>0.45);
}
// Ambient backdrop motion: sums of sine waves at incommensurate frequencies
// (irrational ratios), so the combined path NEVER repeats — unlike CSS
// keyframe loops. Runs on the compositor-friendly transform/rotate props.
function updateLyricsAmbient(){
  const t=performance.now()/1000;
  const bg=document.getElementById('lyricsBg');
  if(bg){
    const x=4.5*Math.sin(t*0.41)+2.5*Math.sin(t*0.113+1.7)+1.5*Math.sin(t*0.73+4.1);
    const y=4.5*Math.sin(t*0.353+2.3)+2.5*Math.sin(t*0.157+0.6)+1.5*Math.sin(t*0.61+5.2);
    const s=1.5+0.14*Math.sin(t*0.271+0.9)+0.08*Math.sin(t*0.097+3.4);
    const r=6*Math.sin(t*0.19+1.1)+3.5*Math.sin(t*0.077+2.8);
    bg.style.transform=`translate(${x.toFixed(2)}%,${y.toFixed(2)}%) scale(${s.toFixed(3)})`;
    bg.style.rotate=r.toFixed(2)+'deg';
  }
  const gl=document.getElementById('ambientGlow');
  if(gl){
    const x=5.5*Math.sin(t*0.47+0.4)+3*Math.sin(t*0.131+2.9);
    const y=5.5*Math.sin(t*0.389+1.9)+3*Math.sin(t*0.101+4.7);
    const s=1.1+0.13*Math.sin(t*0.31+2.2)+0.07*Math.sin(t*0.083+0.3);
    const r=5*Math.sin(t*0.23+3.6)+3*Math.sin(t*0.089+1.4);
    const o=0.55+0.16*Math.sin(t*0.177+1.2)+0.08*Math.sin(t*0.067+3.9);
    gl.style.transform=`translate(${x.toFixed(2)}%,${y.toFixed(2)}%) scale(${s.toFixed(3)})`;
    gl.style.rotate=r.toFixed(2)+'deg';
    gl.style.opacity=o.toFixed(3);
  }
}
function lyricsSyncLoop(){
  const lv=document.getElementById('lyricsView');
  if(!lv.classList.contains('show')){lyrSyncRAF=null;return;}
  syncLyrics();
  if(lyricsMode==='word')updateLyricsEmph(lv);
  updateLyricsAmbient();
  lyrSyncRAF=requestAnimationFrame(lyricsSyncLoop);
}
function startLyricsSync(){if(!lyrSyncRAF)lyricsSyncLoop();}
function stopLyricsSync(){if(lyrSyncRAF){cancelAnimationFrame(lyrSyncRAF);lyrSyncRAF=null;}}

//=================== VISUALIZER PICKER ===================
const VIZ_ICONS=['◯','▐','✦','〰','◤','◎','✧','∞','▃','⁌'];
const VIZ_PICKER_ICONS=[
  'O','|','*','~','M','@','+','8','B','#',
  'o','[]','S','N','F','W','C','P','H','G',
  'R','/','V','^','n','X','E','[]','Q','T'
];
VIZ_ICONS.splice(0,VIZ_ICONS.length,...VIZ_PICKER_ICONS);
let vizPreviewRAF=null;
let vizPreviewItems=[];
let vizPreviewCursor=0;
let vizPreviewLast=0;
function makePreviewParticles(w,h,count=24){
  return Array.from({length:count},()=>({x:Math.random()*w,y:Math.random()*h,vx:0,vy:0,r:Math.random()*2.4+0.8}));
}
function fitPreviewCanvas(item){
  const rect=item.canvas.getBoundingClientRect();
  const dpr=1;
  const w=Math.max(1,Math.floor(rect.width*dpr));
  const h=Math.max(1,Math.floor(rect.height*dpr));
  if(item.canvas.width!==w||item.canvas.height!==h){
    item.canvas.width=w;item.canvas.height=h;
    item.particles=makePreviewParticles(w,h);
  }
}
function isPreviewVisible(item){
  const rect=item.canvas.getBoundingClientRect();
  return rect.bottom>0&&rect.top<innerHeight&&rect.right>0&&rect.left<innerWidth;
}
function refreshVizPreviewAudio(){
  if(!analyser)return;
  if(!freqData){freqData=new Uint8Array(analyser.frequencyBinCount);timeData=new Uint8Array(analyser.fftSize);}
  analyser.getByteFrequencyData(freqData);
  analyser.getByteTimeDomainData(timeData);
  updateVizMetrics();
}
function previewFreqBin(i,count){
  if(freqData&&freqData.length){
    const start=Math.floor(i/count*freqData.length);
    const end=Math.max(start+1,Math.floor((i+1)/count*freqData.length));
    let sum=0;for(let j=start;j<end;j++)sum+=freqData[j]||0;
    return Math.min(1,sum/(end-start)/255*(1+(vizMetrics.peak||0)*.9)+(vizMetrics.beat||0)*.22);
  }
  const now=performance.now();
  return Math.max(.06,Math.min(1,.42+.3*Math.sin(now/360+i*.72)+.2*Math.cos(now/520+i*.31)));
}
function renderVizPreviewThumb(ctx,w,h,mode,parts){
  // Render the ACTUAL visualizer so each thumbnail matches what you'll see.
  // renderViz clears to transparent and draws on top; the .vz-preview container
  // provides the dark backdrop behind the canvas.
  renderViz(ctx,w,h,mode,Array.isArray(parts)?parts:[]);
}
function drawVizPreviews(){
  const picker=document.getElementById('vizPicker');
  if(!picker||!picker.classList.contains('show')){vizPreviewRAF=null;return;}
  const now=performance.now();
  if(now-vizPreviewLast>33){
    vizPreviewLast=now;
    refreshVizPreviewAudio();
    const visible=vizPreviewItems.filter(isPreviewVisible);
    visible.forEach(item=>{
      fitPreviewCanvas(item);
      renderVizPreviewThumb(item.ctx,item.canvas.width,item.canvas.height,item.mode,item.particles);
    });
    if(visible.length)vizPreviewCursor=(vizPreviewCursor+1)%visible.length;
  }
  vizPreviewRAF=requestAnimationFrame(drawVizPreviews);
}
function startVizPreviews(){
  if(vizPreviewRAF)return;
  vizPreviewCursor=0;
  vizPreviewLast=0;
  vizPreviewRAF=requestAnimationFrame(drawVizPreviews);
}
function stopVizPreviews(){
  if(vizPreviewRAF)cancelAnimationFrame(vizPreviewRAF);
  vizPreviewRAF=null;
}
function openVizPicker(){
  const grid=document.getElementById('vizGrid');
  if(!grid)return;
  vizMode=normalizeVizMode(vizMode);
  prefs.vizMode=vizMode;
  grid.innerHTML=VIZ_NAMES.map((n,i)=>{
    const active=i===vizMode?' active':'';
    return `<div class="vz-opt${active}" data-v="${i}">
      <div class="vz-preview"><canvas data-viz-preview="${i}"></canvas></div>
      <span class="vz-name">${vizLabel(i)}</span>
    </div>`;
  }).join('');
  vizPreviewItems=[...grid.querySelectorAll('[data-viz-preview]')].map(canvas=>({
    canvas,
    ctx:canvas.getContext('2d'),
    mode:normalizeVizMode(canvas.dataset.vizPreview),
    particles:[]
  }));
  grid.querySelectorAll('.vz-opt').forEach(el=>{
    el.onclick=()=>{
      const v=normalizeVizMode(el.dataset.v);
      setVizMode(v,{notify:false});
      grid.querySelectorAll('.vz-opt').forEach(o=>o.classList.toggle('active',+o.dataset.v===v));
      toast('Visualizer: '+vizLabel(v));
    };
  });
  document.getElementById('vizPicker').classList.add('show');
  startVizPreviews();
}
function closeVizPicker(){
  document.getElementById('vizPicker').classList.remove('show');
  stopVizPreviews();
}
document.getElementById('vizPickerClose').onclick=closeVizPicker;
document.getElementById('vizPicker').onclick=e=>{if(e.target===e.currentTarget)closeVizPicker();};
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&document.getElementById('vizPicker').classList.contains('show'))closeVizPicker();});
function cycleVisualizer(direction=1){
  const next=(vizMode+direction+VIZ_NAMES.length)%VIZ_NAMES.length;
  setVizMode(next);
  const grid=document.getElementById('vizGrid');
  if(grid&&document.getElementById('vizPicker').classList.contains('show')){
    grid.querySelectorAll('.vz-opt').forEach(o=>o.classList.toggle('active',+o.dataset.v===next));
  }
}

//=================== PLAYBACK ===================
// Mute lives in its own flag: with the Web Audio graph active the elements'
// muted flags are forced off (gain handles it), so audio.muted can't be the
// source of truth — it would be wiped before being read.
let playerMuted=false;
function syncAudioElementLevels(){
  if(gainNode){
    // Volume + mute live in the Web Audio master gain so they are deterministic
    // regardless of whether the browser propagates el.volume through the source node.
    audioEls.forEach(el=>{el.volume=1;el.muted=false;});
    gainNode.gain.setValueAtTime(playerMuted?0:volume,actx.currentTime);
  } else {
    audioEls.forEach(el=>{el.volume=volume;el.muted=playerMuted;});
  }
}
function setTrackGain(el,value,duration=0){
  const g=trackGains.get(el);
  if(!g||!actx)return;
  const now=actx.currentTime;
  value=Math.max(0,Math.min(1,value));
  duration=Math.max(0,+duration||0);
  // Anchor on the ACTUAL current value so an interrupted fade does not pop.
  g.gain.cancelScheduledValues(now);
  const cur=g.gain.value;
  g.gain.setValueAtTime(cur,now);
  if(duration<=0.02||Math.abs(cur-value)<0.001){
    g.gain.setValueAtTime(value,now);
  } else {
    g.gain.linearRampToValueAtTime(value,now+duration);
  }
  trackGainLevels.set(el,value);
}
function pausePlayback(){
  audioEls.forEach(el=>{try{el.pause();}catch(e){}});
  isPlaying=false;
  updatePlayUI();
}
function clearAudioElement(el){
  try{el.pause();}catch(e){}
  if(el._url){URL.revokeObjectURL(el._url);el._url=null;}
  el.removeAttribute('src');
  try{el.load();}catch(e){}
}
async function loadSongIntoElement(el,song,pos=0,stillValid=null){
  // An element being loaded is either about to play (buffer eagerly) or is the
  // standby element doing a background preload (metadata only, stays memory-light).
  // With preload left at 'none', load() fetches nothing, loadedmetadata never
  // fires and waitForMetadata burns its full timeout before play() can start.
  el.preload=(MEMORY_SAVER&&el===audioNext&&!transitionInProgress)?'metadata':'auto';
  // For local tracks read the blob BEFORE tearing down current playback, so the
  // IndexedDB latency overlaps with the old track instead of adding dead air.
  let blob=null;
  if(!song.streamUrl){
    blob=await idbGet('audio_blobs',song.id);
    // While we awaited IndexedDB the element may have been promoted to live
    // playback (rapid Next press) — a stale preload must not touch it anymore.
    if(stillValid&&!stillValid())return false;
    if(!blob||!(blob instanceof Blob)){clearAudioElement(el);toast('Audio file is missing. Re-import this track.');return false;}
  }
  if(stillValid&&!stillValid())return false;
  clearAudioElement(el);
  el.playbackRate=prefs.playbackSpeed||1;
  if(gainNode){el.volume=1;el.muted=false;}else{el.volume=volume;el.muted=playerMuted;}
  if(song.streamUrl){
    el.src=song.streamUrl;el.currentTime=0;
    try{el.load();}catch(e){}
    await waitForMetadata(el,song,pos,2500);
    return true;
  }
  el._url=URL.createObjectURL(blob);
  el.src=el._url;el.currentTime=0;
  try{el.load();}catch(e){}
  await waitForMetadata(el,song,pos,2500);
  return true;
}
function clearNextPreload(){
  const token=(nextPreload.token||0)+1;
  if(nextPreload.objectUrl&&audioNext._url===nextPreload.objectUrl)audioNext._url=null;
  if(nextPreload.objectUrl)URL.revokeObjectURL(nextPreload.objectUrl);
  nextPreload={songId:null,objectUrl:null,token};
  clearAudioElement(audioNext);
}
function nextQueueSongId(){
  if(currentIndex<0||!queue.length||repeat==='one')return null;
  if(currentIndex<queue.length-1)return queue[currentIndex+1];
  return repeat==='all'?queue[0]:null;
}
function waitForMetadata(el,song,pos=0,timeout=1500){
  return new Promise(r=>{
    let done=false,timer=null;
    const srcAtLoad=el.src||'';
    const finish=()=>{
      if(done)return;
      done=true;
      if(timer)clearTimeout(timer);
      if(el.onloadedmetadata===finish)el.onloadedmetadata=null;
      // A newer load replaced this element's source while we waited — this wait
      // is stale: don't write the new track's duration onto the old song object
      // or seek the now-playing element to the old resume position.
      if((el.src||'')!==srcAtLoad){r();return;}
      if(el.duration&&(!song.duration||song.duration<1)){song.duration=el.duration;saveSongs();}
      try{
        if(pos&&Number.isFinite(el.duration))el.currentTime=Math.min(pos,Math.max(0,el.duration-.2));
        else if(pos)el.currentTime=pos;
      }catch(e){}
      r();
    };
    if(el.readyState>=1)finish();
    else{
      el.onloadedmetadata=finish;
      timer=setTimeout(finish,timeout);
    }
  });
}
async function preloadNextSong(){
  const songId=nextQueueSongId();
  if(!songId){clearNextPreload();return;}
  if(nextPreload.songId===songId&&audioNext.src)return;
  const song=getSongById(songId);
  if(!song){clearNextPreload();return;}
  ensureLyricsLoaded(song);
  const token=(nextPreload.token||0)+1;
  clearNextPreload();
  nextPreload.token=token;
  try{
    const ok=await loadSongIntoElement(audioNext,song,0,()=>nextPreload.token===token);
    if(nextPreload.token!==token)return;
    if(!ok)return;
    nextPreload={songId,objectUrl:audioNext._url||null,token};
  }catch(e){
    if(nextPreload.songId===songId)clearNextPreload();
  }
}
async function loadSongIntoAudio(song,pos=0){
  return await loadSongIntoElement(audio,song,pos);
}
async function startAudioElement(el,song){
  try{
    await el.play();
    return true;
  }catch(e){
    console.warn('[Playback start]',e);
    const format=(song&&song.format)||'';
    const unsupported=format==='FLAC'?'This browser cannot play FLAC natively':'Unable to play this audio file';
    toast(e&&e.name==='NotAllowedError'?'Click play to start audio':unsupported);
    isPlaying=false;updatePlayUI();
    return false;
  }
}
function recordSongActivated(songId,song,skipColorUpdate=false){
  isPlaying=true;
  playCounts[songId]=(playCounts[songId]||0)+1;
  lastPlayed[songId]=new Date().toISOString();
  history.unshift({id:songId,t:new Date().toISOString(),song:snapshotSong(song)});
  historyDirty=true;
  // Start the real lyrics request before rendering now-playing state so the
  // lyrics view shows loading only while an actual fetch is active.
  if(!lyricsStore[songId])ensureLyricsLoaded(song);
  updateNowPlaying(song);
  if(!skipColorUpdate)updateColorsFromArt(song.art);
  // Default cover source: upgrade to iTunes high-res in the background; falls
  // back to the existing (JioSaavn/local) artwork automatically on any miss.
  upgradeArtToItunes(song);
  saveAll();renderQueue();highlightPlaying();
  preloadNextSong();
  maybeExtendQueue().then(preloadNextSong).catch(()=>{});
}
async function transitionToSong(songId,targetIndex,{auto=false,duration=null}={}){
  if(transitionInProgress)return;
  const song=getSongById(songId);if(!song)return;
  transitionInProgress=true;
  try{
    initAudioGraph();if(actx.state==='suspended')await actx.resume();
    if(nextPreload.songId!==songId||!audioNext.src){
      const ok=await loadSongIntoElement(audioNext,song,0);
      if(!ok){transitionInProgress=false;playSong(songId);return;}
      nextPreload={songId,objectUrl:audioNext._url||null,token:(nextPreload.token||0)+1};
    }
    audioNext.playbackRate=prefs.playbackSpeed||1;
    setTrackGain(audioNext,0,0);
    syncAudioElementLevels();
    if(!await startAudioElement(audioNext,song)){
      isPlaying=!audio.paused;updatePlayUI();
      transitionInProgress=false;return;
    }
    let fade=duration==null?(auto?+(prefs.crossfade||0):Math.min(0.8,+(prefs.crossfade||0)||0.25)):duration;
    fade=Math.max(0,Math.min(12,fade));
    setTrackGain(audio,0,fade);
    setTrackGain(audioNext,1,fade);
    updateColorsFromArt(song.art, fade);
    if(fade>0)await new Promise(r=>setTimeout(r,(fade+0.25)*1000));
    const oldActive=audio, promoted=audioNext;
    try{oldActive.pause();oldActive.currentTime=0;}catch(e){}
    nextPreload={songId:null,objectUrl:null,token:(nextPreload.token||0)+1};
    audio=promoted;audioNext=oldActive;
    clearAudioElement(audioNext);
    setTrackGain(audio,1,0);setTrackGain(audioNext,0,0);
    currentIndex=targetIndex;
    autoTransitionStartedFor=null;
    recordSongActivated(songId,song,true);
  }catch(e){
    console.warn('[Transition]',e);
    try{await playSong(songId);}catch(_){}
  }finally{
    transitionInProgress=false;
  }
}
async function playSong(songId, fromQueue=false){
  initAudioGraph();if(actx.state==='suspended')await actx.resume();
  let qi=(fromQueue&&queue[currentIndex]===songId)?currentIndex:queue.indexOf(songId);
  if(qi<0){queue.push(songId);qi=queue.length-1;}
  currentIndex=qi;
  const song=getSongById(songId);if(!song)return;
  if(nextPreload.songId===songId&&audioNext.src&&!transitionInProgress){
    // The requested song is already buffered in the standby element — promote it
    // instead of reloading from scratch (hard cut, no crossfade, as before).
    const old=audio;audio=audioNext;audioNext=old;
    nextPreload={songId:null,objectUrl:null,token:(nextPreload.token||0)+1};
    clearAudioElement(audioNext);
    try{audio.currentTime=0;}catch(e){}
    try{audio.pause();}catch(e){}
  }else{
    const ok=await loadSongIntoAudio(song);if(!ok)return;
  }
  setTrackGain(audio,1,0);setTrackGain(audioNext,0,0);
  audio.playbackRate=prefs.playbackSpeed||1;
  if(!await startAudioElement(audio,song))return;
  recordSongActivated(songId,song);
}
function updateColorsFromArt(src, duration = 0.35){
  if(!src)return;
  const img=new Image();
  // Only mark cross-origin for remote URLs; blob:/data: (user imports) fail CORS if marked.
  if(typeof src==='string'&&/^https?:/i.test(src))img.crossOrigin='anonymous';
  img.onload=()=>{ try{ extractColors(img, duration); }catch(e){ console.warn('[color]',e); } };
  img.onerror=()=>{};
  img.src=src;
}
function togglePlay(){
  if(currentIndex<0){if(queue.length){playSong(queue[0]);}else if(songs.length){playByList(songs.map(s=>s.id),0);}return;}
  if(audio.paused){initAudioGraph();if(actx.state==='suspended')actx.resume();startAudioElement(audio,currentSong());}
  else{pausePlayback();return;}
  updatePlayUI();
}
function playByList(ids,idx){if(!ids||!ids.length)return;queue=ids.slice();if(shuffle)shuffleQueue(idx);playSong(queue[shuffle?0:idx]);}
function shuffleQueue(keepIdx){
  if(!queue.length)return;
  if(keepIdx<0||keepIdx>=queue.length)keepIdx=0;
  const cur=queue[keepIdx];const rest=queue.filter((_,i)=>i!==keepIdx);
  for(let i=rest.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[rest[i],rest[j]]=[rest[j],rest[i]];}
  queue=[cur,...rest];
}
async function nextSong(auto){
  if(transitionInProgress)return;
  if(repeat==='one'&&auto){audio.currentTime=0;await startAudioElement(audio,currentSong());return;}
  if(currentIndex<queue.length-1){await transitionToSong(queue[currentIndex+1],currentIndex+1,{auto});}
  else if(repeat==='all'){await transitionToSong(queue[0],0,{auto});}
  else if(infinitePlay&&auto){
    // Queue ran out — try to fetch & play a related song (infinite playback)
    await extendAndContinue();
  }
  else if(auto){isPlaying=false;updatePlayUI();}
  else{toast('End of queue');}
}
async function extendAndContinue(){
  const before=queue.length;
  await maybeExtendQueue();
  if(queue.length>before){await transitionToSong(queue[currentIndex+1],currentIndex+1,{auto:true});}
  else{isPlaying=false;updatePlayUI();toast('No more songs to play');}
}
function prevSong(){
  if(audio.currentTime>3){audio.currentTime=0;return;}
  if(currentIndex>0){currentIndex--;playSong(queue[currentIndex],true);}
  else if(repeat==='all'&&queue.length>1){currentIndex=queue.length-1;playSong(queue[currentIndex],true);}
  else audio.currentTime=0;
}
function maybeStartAutoCrossfade(){
  const cf=+(prefs.crossfade||0);
  if(currentIndex<0)return;
  if(!cf||transitionInProgress||repeat==='one'||!audio.duration)return;
  // Nothing to crossfade INTO on the final track (repeat off, infinite off) —
  // starting a transition here would just flip the UI to "paused" mid-song.
  if(currentIndex>=queue.length-1&&repeat!=='all'&&!infinitePlay)return;
  const remain=audio.duration-audio.currentTime;
  const key=queue[currentIndex]+':'+currentIndex;
  if(remain>0&&remain<=cf&&autoTransitionStartedFor!==key){
    autoTransitionStartedFor=key;
    nextSong(true);
  }
}
function bindPlaybackEvents(el){
  el.addEventListener('ended',()=>{if(el===audio&&!transitionInProgress)nextSong(true);});
  el.addEventListener('error',()=>{
    if(el!==audio)return;
    const s=currentSong();
    toast(s&&s.format==='FLAC'?'This browser cannot play FLAC natively':'Unable to play this audio file');
    isPlaying=false;updatePlayUI();
  });
  el.addEventListener('timeupdate',()=>{
    if(el!==audio||!audio.duration)return;
    const pct=audio.currentTime/audio.duration*100;
    document.getElementById('progFill').style.width=pct+'%';
    drawProgressCanvas();
    document.getElementById('progress').setAttribute('aria-valuenow',Math.round(pct));
    document.getElementById('curTime').textContent=fmt(audio.currentTime);
    document.getElementById('durTime').textContent=fmt(audio.duration);
    maybeStartAutoCrossfade();
    syncPipMiniPlayer();
    saveNowPlayingState();
    syncLyrics();
    syncLyricsTransport();
    updateMediaPositionState();
  });
  el.addEventListener('play',()=>{if(el===audio){isPlaying=true;updatePlayUI();}});
  el.addEventListener('pause',()=>{if(el===audio&&!transitionInProgress){isPlaying=false;updatePlayUI();}});
}
audioEls.forEach(bindPlaybackEvents);

function fmt(s){if(isNaN(s))return '0:00';const m=Math.floor(s/60);return m+':'+String(Math.floor(s%60)).padStart(2,'0');}
function setPlayerVolume(v){
  volume=Math.max(0,Math.min(1,v));
  syncAudioElementLevels();
  document.getElementById('volFill').style.width=volume*100+'%';
  document.getElementById('vol').setAttribute('aria-valuenow',Math.round(volume*100));
  const lyrVolFill=document.getElementById('lyrVolFill');if(lyrVolFill)lyrVolFill.style.width=volume*100+'%';
  const lyrVol=document.getElementById('lyrVol');if(lyrVol)lyrVol.setAttribute('aria-valuenow',Math.round(volume*100));
  syncPipMiniPlayer();
}

// Element/context/rect are cached: this runs per animation frame and per
// timeupdate, and an uncached getBoundingClientRect right after the progress
// fill width write forces a synchronous layout at 60fps.
let _pcCanvas=null,_pcCtx=null,_pcRect=null,_pcRectAt=0;
function drawProgressCanvas() {
  const canvas = _pcCanvas || (_pcCanvas = document.getElementById('progressCanvas'));
  if (!canvas) return;
  const ctx = _pcCtx || (_pcCtx = canvas.getContext('2d'));

  const dpr = window.devicePixelRatio || 1;
  const _t = performance.now();
  if (!_pcRect || _t - _pcRectAt > 500) { _pcRect = canvas.getBoundingClientRect(); _pcRectAt = _t; }
  const rect = _pcRect;
  if (canvas.width !== rect.width * dpr || canvas.height !== rect.height * dpr) {
    canvas.width = rect.width * dpr;
    canvas.height = rect.height * dpr;
  }
  ctx.save();
  ctx.scale(dpr, dpr);
  
  const w = rect.width;
  const h = rect.height;
  ctx.clearRect(0, 0, w, h);
  
  const style = +prefs.progressStyle || 0;
  const pct = (audio && audio.duration) ? (audio.currentTime / audio.duration) : 0;
  const xVal = pct * w;
  
  const activeColor = getAccent();
  const inactiveColor = 'rgba(255, 255, 255, 0.18)';
  const now = Date.now();

  ctx.lineCap = 'round';
  
  if (style === 1) {
    ctx.lineWidth = 3;
    ctx.strokeStyle = inactiveColor;
    ctx.beginPath();
    const waveT = now / 350;
    for (let x = 0; x < w; x += 3) {
      const y = h/2 + Math.sin(x / 14 - waveT) * 4;
      x === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    }
    ctx.stroke();
    
    ctx.strokeStyle = activeColor;
    ctx.beginPath();
    for (let x = 0; x <= xVal; x += 3) {
      const y = h/2 + Math.sin(x / 14 - waveT) * 4;
      x === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    }
    ctx.stroke();
  } else {
    ctx.lineWidth = 4;
    ctx.beginPath(); ctx.strokeStyle = inactiveColor; ctx.moveTo(0, h/2); ctx.lineTo(w, h/2); ctx.stroke();
    ctx.beginPath(); ctx.strokeStyle = activeColor; ctx.moveTo(0, h/2); ctx.lineTo(xVal, h/2); ctx.stroke();
  }
  
  ctx.restore();
}

window.addEventListener('resize', () => {
  _pcRect = null; // re-measure after layout changes
  drawProgressCanvas();
});



//=================== UI UPDATES ===================
// Keep the designed SVG icons — setting textContent to emoji would wipe them.
const SVG_PLAY='<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>';
const SVG_PAUSE='<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>';
const SVG_REPEAT='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>';
const SVG_REPEAT_ONE='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/><text x="12" y="15.5" font-size="9" font-weight="bold" fill="currentColor" stroke="none" text-anchor="middle">1</text></svg>';
const SVG_VOL='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>';
const SVG_MUTED='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>';
const heartSvg=filled=>`<svg width="20" height="20" viewBox="0 0 24 24" fill="${filled?'currentColor':'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>`;
// Player bar / now-playing hearts are SVG; list hearts are plain text glyphs.
function setHeartIcon(el,loved){
  if(!el)return;
  if(el.id==='npHeart'||el.id==='pbHeart')el.innerHTML=heartSvg(!!loved);
  else el.textContent=loved?'♥':'♡';
  el.classList.toggle('loved',!!loved);
}
function updatePlayUI(){
  const bp=document.getElementById('btnPlay');
  bp.innerHTML=isPlaying?SVG_PAUSE:SVG_PLAY;
  bp.setAttribute('aria-label',isPlaying?'Pause':'Play');
  bp.setAttribute('aria-pressed',isPlaying?'true':'false');
  document.getElementById('mpPlay').textContent=isPlaying?'⏸':'▶';
  document.getElementById('btnShuffle').classList.toggle('active',shuffle);
  document.getElementById('btnShuffle').setAttribute('aria-pressed',shuffle?'true':'false');
  document.getElementById('btnRepeat').classList.toggle('active',repeat!=='off');
  document.getElementById('btnRepeat').setAttribute('aria-pressed',repeat!=='off'?'true':'false');
  document.getElementById('btnRepeat').innerHTML=repeat==='one'?SVG_REPEAT_ONE:SVG_REPEAT;

  const lyrPlay=document.getElementById('lyrPlay');if(lyrPlay)lyrPlay.innerHTML=isPlaying?SVG_PAUSE:SVG_PLAY;
  const lyrShuf=document.getElementById('lyrShuffle');if(lyrShuf){lyrShuf.classList.toggle('active',shuffle);lyrShuf.setAttribute('aria-pressed',shuffle?'true':'false');}
  const lyrRep=document.getElementById('lyrRepeat');if(lyrRep){lyrRep.classList.toggle('active',repeat!=='off');lyrRep.setAttribute('aria-pressed',repeat!=='off'?'true':'false');lyrRep.innerHTML=repeat==='one'?SVG_REPEAT_ONE:SVG_REPEAT;}
  if(isPlaying)startVizLoop();
  highlightPlaying();
  syncPipMiniPlayer();
  updateMediaPlaybackState();
}
function updateNowPlaying(song){
  document.getElementById('npArt').src=song.art;
  document.getElementById('npTitle').textContent=song.title;
  document.getElementById('npArtist').textContent=song.artist;
  document.getElementById('pbArt').src=song.art;
  document.getElementById('pbTitle').textContent=song.title;
  document.getElementById('pbArtist').textContent=song.artist;
  document.getElementById('mpArt').src=song.art;
  document.getElementById('mpTitle').textContent=song.title;
  document.getElementById('mpArtist').textContent=song.artist;
  const lyrTitle=document.getElementById('lyrTitle');if(lyrTitle)lyrTitle.textContent=song.title;
  const lyrArtist=document.getElementById('lyrArtist');if(lyrArtist)lyrArtist.textContent=song.artist;
  // Lyrics fullscreen: update cover and background
  const lyrCover=document.getElementById('lyricsCoverArt');
  if(lyrCover)lyrCover.src=song.art;
  const lyrBarArt=document.getElementById('lyrBarArt');if(lyrBarArt)lyrBarArt.src=song.art;
  document.getElementById('lyricsBg').style.backgroundImage=`url(${song.art})`;
  updateHeartUI(song.id);
  loadLyricsView(song.id);

  updatePlayUI();
  syncPipMiniPlayer();
  updateMediaSession(song);
}
//=================== MEDIA SESSION (OS lock-screen / headphone / car controls) ===================
const mediaSessionSupported='mediaSession' in navigator;
function updateMediaSession(song){
  if(!mediaSessionSupported||!song)return;
  try{
    const art=song.art||'';
    const type=art.startsWith('data:image/png')?'image/png':'image/jpeg';
    const artwork=art?[96,128,192,256,384,512].map(sz=>({src:art,sizes:sz+'x'+sz,type})):[];
    navigator.mediaSession.metadata=new MediaMetadata({
      title:song.title||'Unknown',
      artist:song.artist||'Unknown Artist',
      album:song.album||'',
      artwork
    });
  }catch(e){}
  updateMediaPlaybackState();
  updateMediaPositionState();
}
function updateMediaPlaybackState(){
  if(!mediaSessionSupported)return;
  try{navigator.mediaSession.playbackState=isPlaying?'playing':'paused';}catch(e){}
}
let _lastPosState=0;
function updateMediaPositionState(force){
  if(!mediaSessionSupported||!navigator.mediaSession.setPositionState)return;
  const now=Date.now();
  if(!force&&now-_lastPosState<900)return; // throttle: avoid per-timeupdate churn
  _lastPosState=now;
  try{
    if(audio&&audio.duration&&isFinite(audio.duration)&&audio.duration>0){
      navigator.mediaSession.setPositionState({
        duration:audio.duration,
        playbackRate:audio.playbackRate||1,
        position:Math.min(Math.max(0,audio.currentTime),audio.duration)
      });
    }
  }catch(e){}
}
function setupMediaSession(){
  if(!mediaSessionSupported)return;
  const set=(action,handler)=>{try{navigator.mediaSession.setActionHandler(action,handler);}catch(e){}};
  set('play',()=>{if(currentIndex<0||audio.paused)togglePlay();updateMediaPlaybackState();});
  set('pause',()=>{pausePlayback();updateMediaPlaybackState();});
  set('stop',()=>{pausePlayback();updateMediaPlaybackState();});
  set('previoustrack',()=>{prevSong();});
  set('nexttrack',()=>{nextSong(false);});
  set('seekbackward',(d)=>{const off=(d&&d.seekOffset)||10;if(audio)audio.currentTime=Math.max(0,audio.currentTime-off);updateMediaPositionState(true);});
  set('seekforward',(d)=>{const off=(d&&d.seekOffset)||10;if(audio&&audio.duration)audio.currentTime=Math.min(audio.duration,audio.currentTime+off);updateMediaPositionState(true);});
  set('seekto',(d)=>{if(!audio||d.seekTime==null)return;if(d.fastSeek&&'fastSeek'in audio){audio.fastSeek(d.seekTime);}else{audio.currentTime=d.seekTime;}updateMediaPositionState(true);});
}
setupMediaSession();
function updateHeartUI(id){
  const loved=loves[id];
  ['npHeart','pbHeart'].forEach(x=>setHeartIcon(document.getElementById(x),loved));
  const lyrBarHeart=document.getElementById('lyrBarHeart');if(lyrBarHeart)lyrBarHeart.setAttribute('aria-pressed',loved?'true':'false');
}
let pipMiniWindow=null,pipMiniTimer=null;
function getPipMiniDoc(){
  if(!pipMiniWindow||pipMiniWindow.closed)return null;
  return pipMiniWindow.document;
}
function pipMiniSupported(){
  return !!(window.documentPictureInPicture&&documentPictureInPicture.requestWindow);
}
async function openExternalMiniPlayer(){
  if(!pipMiniSupported()){
    document.getElementById('miniPlayer').classList.add('show');
    toast('Pop-out mini player is not supported in this browser');
    return;
  }
  try{
    if(documentPictureInPicture.window&&!documentPictureInPicture.window.closed){
      pipMiniWindow=documentPictureInPicture.window;
      pipMiniWindow.focus();
      syncPipMiniPlayer();
      return;
    }
    pipMiniWindow=await documentPictureInPicture.requestWindow({width:320,height:172});
    buildPipMiniPlayer();
    syncPipMiniPlayer();
    if(pipMiniTimer)clearInterval(pipMiniTimer);
    pipMiniTimer=setInterval(syncPipMiniPlayer,500);
    pipMiniWindow.addEventListener('pagehide',()=>{
      pipMiniWindow=null;
      if(pipMiniTimer)clearInterval(pipMiniTimer);
      pipMiniTimer=null;
    });
  }catch(e){
    console.warn('[Mini player pop-out]',e);
    document.getElementById('miniPlayer').classList.add('show');
    toast('Pop-out blocked - using in-page mini player');
  }
}
// SVG icon set for the pop-out mini player (crisp, scalable, theme-aware via currentColor)
const PIP_ICONS={
  prev:'<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 5h2v14H6zM20 5.5v13a1 1 0 0 1-1.53.85L8.7 13.35a1 1 0 0 1 0-1.7l9.77-6a1 1 0 0 1 1.53.85z"/></svg>',
  next:'<svg viewBox="0 0 24 24" fill="currentColor"><path d="M16 5h2v14h-2zM4 5.5v13a1 1 0 0 0 1.53.85l9.77-6a1 1 0 0 0 0-1.7L5.53 4.65A1 1 0 0 0 4 5.5z"/></svg>',
  play:'<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13a1 1 0 0 0 1.53.85l10.5-6.5a1 1 0 0 0 0-1.7L9.53 4.65A1 1 0 0 0 8 5.5z"/></svg>',
  pause:'<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg>',
  heart:'<svg viewBox="0 0 24 24" fill="currentColor"><path d="M20.8 5.6a5 5 0 0 0-7.1 0L12 7.3l-1.7-1.7a5 5 0 1 0-7.1 7.1L12 21l8.8-8.3a5 5 0 0 0 0-7.1z"/></svg>',
  heartO:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.8 5.6a5 5 0 0 0-7.1 0L12 7.3l-1.7-1.7a5 5 0 1 0-7.1 7.1L12 21l8.8-8.3a5 5 0 0 0 0-7.1z"/></svg>',
  close:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>'
};
function buildPipMiniPlayer(){
  const d=getPipMiniDoc();if(!d)return;
  const accent=getAccent();
  d.body.innerHTML='';
  d.head.innerHTML=`<style>
    *{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
    html,body{margin:0;width:100%;height:100%;overflow:hidden;font-family:Inter,system-ui,-apple-system,'Segoe UI',sans-serif;color:#fff;background:#000}
    :root{--acc:${accent}}
    .bg{position:fixed;inset:-30px;background-size:cover;background-position:center;filter:blur(30px) saturate(1.5) brightness(.55);transform:scale(1.25)}
    .veil{position:fixed;inset:0;background:linear-gradient(120deg,rgba(8,8,12,.55),rgba(6,6,10,.82))}
    .wrap{position:relative;height:100%;display:grid;grid-template-columns:96px 1fr;gap:12px;padding:12px}
    .art{width:96px;height:96px;align-self:center;border-radius:12px;object-fit:cover;background:#1a1a22;box-shadow:0 10px 26px -8px rgba(0,0,0,.7),0 0 0 1px rgba(255,255,255,.08)}
    .right{min-width:0;display:flex;flex-direction:column;justify-content:center;gap:7px;padding-right:2px}
    .head{display:flex;align-items:flex-start;gap:8px;min-width:0}
    .meta{min-width:0;flex:1}
    .title{font-weight:750;font-size:13.5px;letter-spacing:-.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .artist{font-size:11px;opacity:.68;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .love{border:0;background:rgba(255,255,255,.12);color:#fff;width:26px;height:26px;border-radius:50%;display:flex;align-items:center;justify-content:center;cursor:pointer;transition:.18s;padding:0;flex-shrink:0}
    .love:hover{background:rgba(255,255,255,.22)}
    .love svg{width:13px;height:13px}
    .love.on{background:var(--acc);box-shadow:0 3px 12px -2px var(--acc)}
    .prog{display:flex;flex-direction:column;gap:3px}
    .track{position:relative;height:4px;border-radius:3px;background:rgba(255,255,255,.18);cursor:pointer}
    .track:hover{height:6px;margin:-1px 0}
    .fill{position:absolute;left:0;top:0;bottom:0;border-radius:3px;background:linear-gradient(90deg,#fff,var(--acc));width:0%}
    .times{display:flex;justify-content:space-between;font-size:9.5px;opacity:.55;font-variant-numeric:tabular-nums}
    .ctrls{display:flex;align-items:center;justify-content:center;gap:16px;margin-top:1px}
    .ctrl{border:0;background:none;color:#fff;cursor:pointer;padding:0;display:flex;align-items:center;justify-content:center;opacity:.9;transition:.16s}
    .ctrl:hover{opacity:1;transform:scale(1.14)}
    .ctrl svg{width:20px;height:20px}
    .play-btn{width:40px;height:40px;border-radius:50%;background:#fff;color:#111;box-shadow:0 5px 16px -4px rgba(0,0,0,.55)}
    .play-btn:hover{transform:scale(1.08)}
    .play-btn svg{width:19px;height:19px}
  </style>`;
  d.body.innerHTML=`
    <div class="bg" id="pipBg"></div>
    <div class="veil"></div>
    <div class="wrap">
      <img class="art" id="pipArt" alt="Album artwork">
      <div class="right">
        <div class="head">
          <div class="meta"><div class="title" id="pipTitle">Not Playing</div><div class="artist" id="pipArtist"></div></div>
          <button class="love" id="pipLove" title="Love">${PIP_ICONS.heartO}</button>
        </div>
        <div class="prog">
          <div class="track" id="pipTrack"><div class="fill" id="pipFill"></div></div>
          <div class="times"><span id="pipCur">0:00</span><span id="pipDur">0:00</span></div>
        </div>
        <div class="ctrls">
          <button class="ctrl" id="pipPrev" title="Previous">${PIP_ICONS.prev}</button>
          <button class="ctrl play-btn" id="pipPlay" title="Play/Pause">${PIP_ICONS.play}</button>
          <button class="ctrl" id="pipNext" title="Next">${PIP_ICONS.next}</button>
        </div>
      </div>
    </div>`;
  d.getElementById('pipPrev').onclick=()=>prevSong();
  d.getElementById('pipPlay').onclick=()=>togglePlay();
  d.getElementById('pipNext').onclick=()=>nextSong(false);
  d.getElementById('pipLove').onclick=()=>{const s=currentSong();if(s){toggleLove(s.id);syncPipMiniPlayer();}};
  const seek=e=>{const t=d.getElementById('pipTrack');const r=t.getBoundingClientRect();const ratio=Math.max(0,Math.min(1,(e.clientX-r.left)/r.width));if(audio.duration)audio.currentTime=ratio*audio.duration;syncPipMiniPlayer();};
  d.getElementById('pipTrack').onpointerdown=e=>{seek(e);const mv=ev=>seek(ev);const up=()=>{d.removeEventListener('pointermove',mv);d.removeEventListener('pointerup',up);};d.addEventListener('pointermove',mv);d.addEventListener('pointerup',up);};
}
function syncPipMiniPlayer(){
  const d=getPipMiniDoc();if(!d)return;
  const s=currentSong();
  const setHTML=(id,html)=>{const el=d.getElementById(id);if(el)el.innerHTML=html;};
  const setText=(id,text)=>{const el=d.getElementById(id);if(el)el.textContent=text;};
  const art=d.getElementById('pipArt');if(art&&s&&art.src!==s.art)art.src=s.art;
  const bg=d.getElementById('pipBg');if(bg&&s)bg.style.backgroundImage=`url("${s.art}")`;
  setText('pipTitle',s?s.title:'Not Playing');
  setText('pipArtist',s?s.artist:'');
  setHTML('pipPlay',isPlaying?PIP_ICONS.pause:PIP_ICONS.play);
  setText('pipCur',fmt(audio.currentTime||0));
  setText('pipDur',fmt(audio.duration||0));
  const fill=d.getElementById('pipFill');
  if(fill)fill.style.width=(audio.duration?Math.min(100,(audio.currentTime/audio.duration)*100):0)+'%';
  const love=d.getElementById('pipLove');
  if(love){const on=!!(s&&loves[s.id]);love.classList.toggle('on',on);love.innerHTML=on?PIP_ICONS.heart:PIP_ICONS.heartO;}
}
function currentSong(){return getSongById(queue[currentIndex]);}
const CAST_SENDER_URL='https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1';
let castSenderLoading=null, castReady=false, castOptionsAppId='';
function getCastableAudioUrl(song){
  if(!song)return '';
  if(/^https?:\/\//i.test(song.streamUrl||''))return song.streamUrl;
  if(Array.isArray(song.downloadUrl)){
    const best=song.downloadUrl.find(q=>/^https?:\/\//i.test(q?.url||q?.link||'')&&(String(q?.quality||'').includes('320')||String(q?.quality||'').includes('high')))
      ||song.downloadUrl.find(q=>/^https?:\/\//i.test(q?.url||q?.link||''));
    if(best)return best.url||best.link||'';
  }
  return '';
}
function mimeFromCastUrl(song,url){
  const fmt=String(song?.format||'').toLowerCase();
  const clean=String(url||'').split('?')[0].toLowerCase();
  if(fmt.includes('mp3')||clean.endsWith('.mp3'))return 'audio/mpeg';
  if(fmt.includes('m4a')||fmt.includes('mp4')||fmt.includes('aac')||clean.endsWith('.m4a')||clean.endsWith('.mp4')||clean.endsWith('.aac'))return 'audio/mp4';
  if(fmt.includes('ogg')||clean.endsWith('.ogg')||clean.endsWith('.oga'))return 'audio/ogg';
  if(fmt.includes('opus')||clean.endsWith('.opus'))return 'audio/ogg';
  if(fmt.includes('wav')||clean.endsWith('.wav'))return 'audio/wav';
  if(fmt.includes('flac')||clean.endsWith('.flac'))return 'audio/flac';
  return 'audio/mpeg';
}
function parseCastLyrics(raw){
  const text=String(raw||'').trim();
  if(!text)return [];
  const timed=[];
  text.split(/\r?\n/).forEach(line=>{
    const tags=[...line.matchAll(/\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g)];
    const lyric=line.replace(/\[[^\]]+\]/g,'').trim();
    tags.forEach(tag=>{
      const frac=tag[3]||'0';
      const ms=frac.length===3?+frac:(frac.length===2?+frac*10:+frac*100);
      timed.push({time:(+tag[1])*60+(+tag[2])+ms/1000,text:lyric});
    });
  });
  timed.sort((a,b)=>a.time-b.time);
  if(timed.length)return timed;
  return text.split(/\r?\n/).filter(Boolean).map((line,i)=>({time:i*4,text:line.trim()}));
}
function buildCastMediaInfo(song,url){
  const mediaInfo=new chrome.cast.media.MediaInfo(url,mimeFromCastUrl(song,url));
  const metadata=new chrome.cast.media.MusicTrackMediaMetadata();
  metadata.title=song.title||'Unknown';
  metadata.artist=song.artist||'Unknown Artist';
  metadata.albumName=song.album||'';
  if(song.art)metadata.images=[new chrome.cast.Image(song.art)];
  mediaInfo.metadata=metadata;
  mediaInfo.streamType=chrome.cast.media.StreamType.BUFFERED;
  mediaInfo.customData={
    title:song.title||'Unknown',
    artist:song.artist||'Unknown Artist',
    album:song.album||'',
    art:song.art||'',
    lyrics:lyricsStore[song.id]||'',
    parsedLyrics:parseCastLyrics(lyricsStore[song.id]||'')
  };
  return mediaInfo;
}
function initCastApi(force=false){
  if(!window.cast?.framework||!window.chrome?.cast||!prefs.castReceiverAppId)return false;
  if(castReady&&!force&&castOptionsAppId===prefs.castReceiverAppId)return true;
  try{
    cast.framework.CastContext.getInstance().setOptions({
      receiverApplicationId:prefs.castReceiverAppId,
      autoJoinPolicy:chrome.cast.AutoJoinPolicy.ORIGIN_SCOPED
    });
    castReady=true;
    castOptionsAppId=prefs.castReceiverAppId;
    return true;
  }catch(e){
    console.warn('[Cast init]',e);
    return false;
  }
}
function ensureCastSenderLoaded(){
  if(window.cast?.framework&&window.chrome?.cast){
    initCastApi();
    return Promise.resolve(true);
  }
  if(castSenderLoading)return castSenderLoading;
  castSenderLoading=new Promise(resolve=>{
    let settled=false;
    const done=value=>{
      if(settled)return;
      settled=true;
      if(!value)castSenderLoading=null;
      resolve(value);
    };
    const oldCb=window.__onGCastApiAvailable;
    window.__onGCastApiAvailable=isAvailable=>{
      if(typeof oldCb==='function')try{oldCb(isAvailable);}catch(e){}
      done(!!isAvailable&&initCastApi());
    };
    const existing=[...document.scripts].find(s=>s.src===CAST_SENDER_URL);
    if(existing){
      setTimeout(()=>done(!!(window.cast?.framework&&window.chrome?.cast)&&initCastApi()),1500);
      return;
    }
    const script=document.createElement('script');
    script.src=CAST_SENDER_URL;
    script.async=true;
    script.onerror=()=>done(false);
    document.head.appendChild(script);
    setTimeout(()=>done(!!(window.cast?.framework&&window.chrome?.cast)&&initCastApi()),6000);
  });
  return castSenderLoading;
}
async function castLyricsMode(){
  const song=currentSong();
  if(!song){toast('Nothing playing');return;}
  const url=getCastableAudioUrl(song);
  if(!url){toast('Cast needs an online audio URL');return;}
  if(!prefs.castReceiverAppId){
    const id=prompt('Enter your Google Cast Custom Receiver App ID for lyrics mode:','');
    if(!id){toast('Receiver App ID required for lyrics mode');return;}
    prefs.castReceiverAppId=id.trim();
    saveAllImmediate();
  }
  toast('Connecting to Cast...');
  const ready=await ensureCastSenderLoaded();
  if(!ready){toast('Cast is unavailable in this browser');return;}
  try{
    const ctx=cast.framework.CastContext.getInstance();
    let session=ctx.getCurrentSession();
    if(!session)session=await ctx.requestSession();
    if(!session){toast('No Cast session');return;}
    if(!lyricsStore[song.id]){
      toast('Loading lyrics for Cast...');
      await ensureLyricsLoaded(song);
    }
    const req=new chrome.cast.media.LoadRequest(buildCastMediaInfo(song,url));
    req.currentTime=Math.max(0,audio.currentTime||0);
    req.autoplay=true;
    await session.loadMedia(req);
    pausePlayback();
    toast('Casting lyrics mode');
  }catch(e){
    console.warn('[Cast]',e);
    toast('Could not start Cast');
  }
}
let _hlPrevRow=null;
function highlightPlaying(){
  const curId=queue[currentIndex];
  const sel=curId?('.song-row[data-id="'+(window.CSS&&CSS.escape?CSS.escape(curId):curId)+'"]'):null;
  const curRow=sel?document.querySelector(sel):null;
  // Revert the previously highlighted row only if it differs (avoids O(n) full re-scan).
  if(_hlPrevRow&&_hlPrevRow!==curRow){
    _hlPrevRow.classList.remove('playing');
    const n=_hlPrevRow.querySelector('.t-num');
    if(n)n.textContent=n.dataset.num;
  }
  if(curRow){
    curRow.classList.toggle('playing',isPlaying);
    const n=curRow.querySelector('.t-num');
    if(n){
      if(isPlaying){ if(!n.querySelector('.eqbars')) n.innerHTML='<span class="eqbars"><span></span><span></span><span></span></span>'; }
      else n.textContent=n.dataset.num;
    }
  }
  _hlPrevRow=curRow;
}

//=================== RENDER VIEWS ===================
const main=document.getElementById('main');
let pendingViewTimer=null;
function setView(v,param){
  if(v==='saavn'){
    const input=document.getElementById('searchInput');
    v='search';param=param||(input&&input.value)||saavnLastQuery||'';
  }
  if(v==='explore')v='home';
  currentView=v;currentParam=param||null;LS.set('music_player_view',v);
  document.querySelectorAll('.side-item').forEach(i=>i.classList.toggle('active',
    i.dataset.view===v||
    (v==='playlist'&&i.dataset.view==='playlists')||
    (v==='playlist'&&i.dataset.plid===param)||
    (v==='genreOnline'&&i.dataset.view==='genres')||
    (v==='artistOnline'&&i.dataset.view==='artists')
  ));
  document.querySelectorAll('.mob-nav-btn').forEach(i => i.classList.toggle('active',
    i.dataset.view === v ||
    (v === 'explore' && i.dataset.view === 'home') ||
    (v === 'search' && i.dataset.view === 'search-trigger') ||
    (v === 'playlists' && i.dataset.view === 'songs') ||
    (v === 'playlist' && i.dataset.view === 'songs') ||
    (v === 'albums' && i.dataset.view === 'songs') ||
    (v === 'album' && i.dataset.view === 'songs') ||
    (v === 'artists' && i.dataset.view === 'songs') ||
    (v === 'artist' && i.dataset.view === 'songs') ||
    (v === 'genres' && i.dataset.view === 'songs') ||
    (v === 'genre' && i.dataset.view === 'songs') ||
    (v === 'history' && i.dataset.view === 'songs') ||
    (v === 'queue' && i.dataset.view === 'songs')
  ));
  main.classList.add('fade');
  if(pendingViewTimer)clearTimeout(pendingViewTimer);
  pendingViewTimer=setTimeout(()=>{
    pendingViewTimer=null;
    render(v,param);
    if (window.innerWidth <= 768 && ['songs', 'albums', 'artists', 'playlists', 'genres', 'history', 'queue'].includes(v)) {
      const subNavHTML = getMobileSubNavHTML(v);
      const titleEl = main.querySelector('.view-title');
      if (titleEl) {
        titleEl.insertAdjacentHTML('afterend', subNavHTML);
      } else {
        main.insertAdjacentHTML('afterbegin', subNavHTML);
      }
    }
    main.classList.remove('fade');
  },100);
}
function render(v,param){
  currentParam=param||null;
  if(songs.length===0&&['songs','albums','recent'].includes(v)){renderEmpty();return;}
  if(v==='home')renderHome();
  else if(v==='songs')renderSongs();
  else if(v==='local')renderLocal(param);
  else if(v==='recent')renderSongs('recent');
  else if(v==='liked')renderPlaylist('liked');
  else if(v==='playlists')renderPlaylists();
  else if(v==='albums')renderAlbums();
  else if(v==='artists')renderArtists(param);
  else if(v==='artistOnline')renderArtistOnline(param);
  else if(v==='artist')renderArtist(param);
  else if(v==='album')renderAlbumDetail(param);
  else if(v==='genres')renderGenres();
  else if(v==='genreOnline')renderGenreOnline(param);
  else if(v==='genre')renderSongs('genre',param);
  else if(v==='history')renderHistory();
  else if(v==='downloaded')renderSongs();
  else if(v==='playlist')renderPlaylist(param);
  else if(v==='focus')renderFocus();
  else if(v==='search')renderSearch(param);
  else if(v==='stats')renderStats();
  else if(v==='saavn')renderSaavn(param);
  else if(v==='explore')renderExplore();
  else if(v==='saavnPlaylist')renderSaavnPlaylist(param);
  else if(v==='queue')renderQueueView();
}

function getMobileSubNavHTML(activeView) {
  const views = [
    { id: 'songs', label: 'Songs' },
    { id: 'albums', label: 'Albums' },
    { id: 'artists', label: 'Artists' },
    { id: 'playlists', label: 'Playlists' },
    { id: 'genres', label: 'Genres' },
    { id: 'history', label: 'History' },
    { id: 'queue', label: 'Queue' }
  ];
  return `<div class="mobile-sub-nav">` + 
    views.map(v => `<button class="mobile-sub-btn ${v.id === activeView ? 'active' : ''}" onclick="setView('${v.id}')">${v.label}</button>`).join('') +
    `</div>`;
}

function renderQueueView() {
  let h = `<div class="view-title">Queue</div>`;
  if (queue.length === 0) {
    h += `<div class="empty"><h2>Queue is empty</h2><p>Play some songs to populate the queue</p></div>`;
    main.innerHTML = h;
    return;
  }
  
  h += `<div class="queue-toolbar" style="margin-bottom:16px; display:flex; gap:10px;">
    <button class="pill-btn accent" onclick="openAddQueueModal()">+ Add Queue</button>
    ${queue.length > 1 ? `<button class="pill-btn" onclick="clearQueueAfterCurrent()">Clear Queue</button>` : ''}
  </div>
  <div class="queue-count" style="margin-bottom:12px; font-size:13px; opacity:0.8;">Playing Next · ${Math.max(0, queue.length - (currentIndex + 1))} up next</div>`;
  
  queue.forEach((id, i) => {
    const s = getSongById(id);
    if (!s) return;
    h += `<div class="q-item ${i === currentIndex ? 'current' : ''}" onclick="currentIndex=${i};playSong('${id}',true)" style="display:flex; align-items:center; gap:12px; padding:10px; border-radius:8px; cursor:pointer; background: ${i === currentIndex ? 'rgba(255,255,255,0.1)' : 'rgba(255,255,255,0.03)'}; margin-bottom:8px;">
      <div style="font-size:12px; opacity:0.5; width:20px; text-align:center;">${i + 1}</div>
      <img src="${s.art}" alt="Track artwork" loading="lazy" decoding="async" style="width:40px; height:40px; border-radius:6px; object-fit:cover;">
      <div style="flex:1; min-width:0;">
        <div style="font-size:14px; font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; color:${i === currentIndex ? 'var(--color-accent)' : '#fff'}">${esc(s.title)}</div>
        <div style="font-size:12px; opacity:0.75; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${esc(s.artist)}</div>
      </div>
      ${i === currentIndex ? '' : `<button onclick="event.stopPropagation();removeQueueItem(${i})" style="background:none; border:none; color:#ff4d8d; font-size:16px; padding:0 8px; cursor:pointer;">✕</button>`}
    </div>`;
  });
  
  main.innerHTML = h;
}
function renderEmpty(){
  main.innerHTML=`<div class="empty"><div class="big-ico"><svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg></div><h2>Your library is empty</h2>
    <p>Import music to get started</p><div><button class="pill-btn accent" onclick="document.getElementById('fileInput').click()">Import Music</button></div></div>`;
}
function cardHTML(art,title,sub,onclick){
  return `<div class="card" onclick="${onclick}"><div class="art"><img loading="lazy" decoding="async" src="${art}" alt="Track artwork"><div class="play-ov">▶</div></div>
    <div class="c-title">${esc(title)}</div><div class="c-sub">${esc(sub)}</div></div>`;
}
// Square-card grid for song lists. Each card is a `.song-row` (so attachSongRows
// wires select / double-click-play / context-menu / drag) with an `.art-play`
// overlay (so the global play handler starts it), matching the app's album cards.
function songCard(s,extraAttr='',opts={}){
  const dur=opts.badge&&s.duration?`<span class="dur-badge">${fmt(s.duration)}</span>`:'';
  return `<div class="card song-row" data-id="${s.id}" ${extraAttr} draggable="true">
    <div class="art"><img loading="lazy" decoding="async" src="${s.art}" onerror="this.style.visibility='hidden'" alt="Track artwork">
      <div class="play-ov art-play" data-play="${s.id}">▶</div>${dur}</div>
    <div class="c-title">${esc(s.title)}</div><div class="c-sub">${esc(s.artist)}</div></div>`;
}
// A library of a few thousand tracks used to be emitted as one giant innerHTML
// string, costing a multi-second parse + layout on the main thread before anything
// appeared. Only the first chunk is returned inline now; the rest is appended in
// rAF-spaced batches, so the view paints straight away and stays interactive while
// it fills. `_gridChunkDone` lets each caller re-run its own row binder over just
// the newly added cards (see attachSongRows, renderSaavnResults, renderSaavnPlaylist).
const GRID_CHUNK=120;
let _gridToken=0;
let _gridChunkDone=null;
function songGridHTML(list,extraAttr='',opts={}){
  const token=++_gridToken;
  _gridChunkDone=null;             // the caller re-registers immediately after this returns
  const gid='grid_'+token;
  const first=list.slice(0,GRID_CHUNK);
  const rest=list.slice(GRID_CHUNK);
  if(rest.length)scheduleGridChunks(gid,rest,extraAttr,opts,token);
  return `<div class="grid" id="${gid}">`+first.map(s=>songCard(s,extraAttr,opts)).join('')+`</div>`;
}
function scheduleGridChunks(gid,rest,extraAttr,opts,token){
  let i=0;
  // setTimeout rather than requestAnimationFrame: rAF is suspended whenever the
  // page is not being composited (hidden tab, minimised window, headless), which
  // would leave the list permanently truncated. A macrotask still yields to input
  // and lets the browser paint between batches, which is all this needs.
  const schedule=()=>setTimeout(step,0);
  const step=()=>{
    if(token!==_gridToken)return;      // a newer render superseded this grid
    const el=document.getElementById(gid);
    if(!el||!el.isConnected)return;    // the view was replaced under us
    const slice=rest.slice(i,i+GRID_CHUNK);
    if(!slice.length)return;
    const before=el.children.length;
    el.insertAdjacentHTML('beforeend',slice.map(s=>songCard(s,extraAttr,opts)).join(''));
    i+=GRID_CHUNK;
    const added=[];
    for(let k=before;k<el.children.length;k++)added.push(el.children[k]);
    if(_gridChunkDone)_gridChunkDone(added);
    highlightPlaying();                // the now-playing row may sit in this batch
    if(i<rest.length)schedule();
  };
  schedule();
}
// Rows of the grid most recently built by songGridHTML, so binding stays scoped to
// that list instead of every .song-row in the document (two lists on screen used to
// get each other's double-click-to-play list).
function currentGridRows(){
  const el=document.getElementById('grid_'+_gridToken);
  return el?[...el.querySelectorAll('.song-row')]:[...document.querySelectorAll('.song-row')];
}
// Shimmer placeholder grid shown while search results load.
function skeletonGrid(n=12){
  let c='';for(let i=0;i<n;i++)c+=`<div class="skel-card"><div class="skel-art"></div><div class="skel-line" style="width:80%"></div><div class="skel-line" style="width:55%"></div></div>`;
  return `<div class="grid">${c}</div>`;
}
function renderHome(){
  const recent=songs.slice(-10).reverse();
  const played=Object.keys(playCounts).sort((a,b)=>playCounts[b]-playCounts[a]).map(id=>getSongById(id)).filter(Boolean).slice(0,10);
  let h=`<div class="view-title">Home</div>`;
  h+=`<div class="row-section"><div class="row-head"><h3>Recently Added</h3></div><div class="hscroll">`;
  recent.forEach(s=>h+=cardHTML(s.art,s.title,s.artist,`playSong('${s.id}')`));
  h+=`</div></div>`;
  if(played.length){h+=`<div class="row-section"><div class="row-head"><h3>Recently Played</h3></div><div class="hscroll">`;
    played.forEach(s=>h+=cardHTML(s.art,s.title,s.artist,`playSong('${s.id}')`));h+=`</div></div>`;}
  if(playlists.length){h+=`<div class="row-section"><div class="row-head"><h3>Made For You</h3></div><div class="hscroll">`;
    playlists.forEach(p=>h+=cardHTML(playlistCover(p),p.name,p.songs.length+' songs',`setView('playlist','${p.id}')`));h+=`</div></div>`;}
  h+=`<div id="exploreBody"></div>`;
  main.innerHTML=h;
  loadExplore(false);
}
function sortSongs(list){
  const f=sortState.field,d=sortState.dir;
  return list.slice().sort((a,b)=>{
    let av,bv;
    if(f==='plays'){av=playCounts[a.id]||0;bv=playCounts[b.id]||0;}
    else if(f==='time'){av=a.duration||0;bv=b.duration||0;}
    else if(f==='date'){av=a.added||0;bv=b.added||0;}
    else if(f==='love'){av=loves[a.id]?1:0;bv=loves[b.id]?1:0;}
    else{av=(a[f]||'').toString().toLowerCase();bv=(b[f]||'').toString().toLowerCase();}
    return (av<bv?-1:av>bv?1:0)*d;
  });
}
function renderSongs(mode,param){
  let list=songs;
  if(mode==='recent')list=songs.slice(-50).reverse();
  if(mode==='genre')list=songs.filter(s=>s.genre===param);
  list=sortSongs(list);
  const title=mode==='genre'?param:(mode==='recent'?'Recently Added':'Songs');
  main.innerHTML=`<div class="view-title">${esc(title)}</div>`+songGridHTML(list);
  attachSongRows(list);
  highlightPlaying();
}
// Device-imported files (added via handleFiles) get ids prefixed "song_"; demo
// tracks are "demo_" and downloads carry a saavnId — so this is the pure "local
// files" set. Their audio blobs live in IndexedDB, so they persist across reloads.
function localFileList(){
  return songs.filter(s=>typeof s.id==='string'&&s.id.startsWith('song_'));
}
function renderLocal(query){
  backfillLocalCovers(); // fetch iTunes covers for any local files still on a placeholder
  const all=localFileList();
  const term=String(query||'').toLowerCase().trim();
  // When arriving here via the search bar, filter local files by the query.
  const filtered=term?all.filter(s=>[s.title,s.artist,s.album].some(x=>String(x||'').toLowerCase().includes(term))):all;
  const list=sortSongs(filtered);
  const count=list.length;
  const pickFiles=()=>document.getElementById('fileInput')?.click();
  let h=`<div class="view-title">Local Files${term?` · "${esc(query)}"`:''}</div>
    <div class="genre-actions">
      <button class="pill-btn accent" id="localAdd" style="margin:0">＋ Add Files</button>
      ${count?`<button class="pill-btn" id="localPlay" style="margin:0">▶ Play All</button>
      <button class="pill-btn" id="localShuffle" style="margin:0">⇄ Shuffle</button>`:''}
      <span style="font-size:12px;opacity:.85;font-weight:700;text-transform:uppercase;letter-spacing:.5px">${count} ${term?`match${count!==1?'es':''}`:`file${count!==1?'s':''}`} · ${term?`of ${all.length} on this device`:'saved on this device'}</span>
    </div>`;
  // Empty state: distinguish "no files at all" from "no matches for the search".
  if(!count&&term){
    h+=`<div class="empty" style="padding:40px 0"><div class="big-ico">🔍</div><h2>No local files match "${esc(query)}"</h2><p style="opacity:.8">Clear the search to see all ${all.length} file${all.length!==1?'s':''}.</p></div>`;
    main.innerHTML=h;
    document.getElementById('localAdd')?.addEventListener('click',pickFiles);
    return;
  }
  if(!count){
    h+=`<div class="empty"><div class="big-ico"><svg width="60" height="60" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/><line x1="12" y1="11" x2="12" y2="17"/><polyline points="9 14 12 11 15 14"/></svg></div>
      <h2>No local files yet</h2>
      <p style="max-width:420px">Add songs from your device — they're saved here and reload automatically every time you open Wavely.</p>
      <button class="pill-btn accent" id="localAddEmpty" style="margin-top:14px">＋ Add Files</button></div>`;
    main.innerHTML=h;
    document.getElementById('localAdd')?.addEventListener('click',pickFiles);
    document.getElementById('localAddEmpty')?.addEventListener('click',pickFiles);
    return;
  }
  h+=songGridHTML(list);
  main.innerHTML=h;
  attachSongRows(list);
  const ids=list.map(s=>s.id);
  document.getElementById('localAdd')?.addEventListener('click',pickFiles);
  document.getElementById('localPlay')?.addEventListener('click',()=>playByList(ids,0));
  document.getElementById('localShuffle')?.addEventListener('click',()=>{
    const sh=ids.slice();
    for(let i=sh.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[sh[i],sh[j]]=[sh[j],sh[i]];}
    playByList(sh,0);
  });
  highlightPlaying();
}
function likedSongList(){
  return Object.keys(loves).map(id=>getSongById(id)).filter(Boolean);
}
function renderLiked(){
  const list=likedSongList();
  let h=`<div class="view-title">Liked</div>`;
  if(!list.length){
    main.innerHTML=h+`<div class="empty"><div class="big-ico">♡</div><h2>No liked songs yet</h2><p>Tap the heart on any song to add it here.</p></div>`;
    return;
  }
  const ids=list.map(s=>s.id);
  h+=`<div class="genre-actions">
    <button class="pill-btn accent" id="likedPlay" style="margin:0">▶ Play</button>
    <button class="pill-btn" id="likedShuffle" style="margin:0">⇄ Shuffle</button>
    <span style="font-size:12px;opacity:.85;font-weight:700;text-transform:uppercase;letter-spacing:.5px">${list.length} song${list.length!==1?'s':''}</span>
  </div>`+songGridHTML(list);
  main.innerHTML=h;
  document.getElementById('likedPlay').onclick=()=>playByList(ids,0);
  document.getElementById('likedShuffle').onclick=()=>{
    queue=ids.slice();
    shuffleQueue(0);
    playSong(queue[0]);
  };
  attachSongRows(list);
  highlightPlaying();
}
function likedPlaylist(){
  const likedIds=Object.keys(loves).filter(id=>!!getSongById(id));
  return {id:'liked',name:'Liked Songs',songs:likedIds,desc:'Songs you marked with the heart',builtin:true};
}
function heavyRotationPlaylist(){
  const topSongIds=Object.keys(playCounts)
    .filter(id=>!!getSongById(id)&&(playCounts[id]||0)>0)
    .sort((a,b)=>(playCounts[b]||0)-(playCounts[a]||0))
    .slice(0,25);
  return {id:'heavy_rotation',name:'Heavy Rotation',songs:topSongIds,desc:'Your most played tracks on Wavely',builtin:true};
}
function recentlyAddedPlaylist(){
  const recentIds=[...songs]
    .slice(-25)
    .reverse()
    .map(s=>s.id);
  return {id:'recently_added',name:'Recently Added',songs:recentIds,desc:'The latest additions to your music library',builtin:true};
}
function allPlaylistCards(){
  return [likedPlaylist(),heavyRotationPlaylist(),recentlyAddedPlaylist(),...playlists];
}
function resolvePlaylist(id){
  if(id==='liked')return likedPlaylist();
  if(id==='heavy_rotation')return heavyRotationPlaylist();
  if(id==='recently_added')return recentlyAddedPlaylist();
  return playlists.find(x=>x.id===id);
}
function playlistSongs(p){
  return (p?.songs||[]).map(id=>getSongById(id)).filter(Boolean);
}
function renderPlaylists(){
  const cards=allPlaylistCards();
  let h=`<div style="display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:18px">
    <div class="view-title" style="margin:0">Playlists</div>
    <button class="pill-btn accent" style="margin:0" onclick="createPlaylistFromPrompt()">+ New Playlist</button>
  </div>`;
  if(!cards.length){
    main.innerHTML=h+`<div class="empty"><div class="big-ico">♪</div><h2>No playlists yet</h2><p>Create a playlist or like songs to build your library.</p></div>`;
    return;
  }
  h+=`<div class="grid">`;
  cards.forEach(p=>{
    const count=playlistSongs(p).length;
    h+=cardHTML(playlistCover(p),p.name,(p.builtin?'Built-in · ':'')+count+' song'+(count===1?'':'s'),`setView('playlist','${p.id}')`);
  });
  h+=`</div>`;
  main.innerHTML=h;
}
// Returns a thumbnail with a hover play-button overlay. Clicking the overlay
// plays that song (handled by a global capture-phase listener below).
function artThumb(s){
  return `<span class="art-thumb"><img class="t-art" loading="lazy" decoding="async" src="${s.art}" onerror="this.style.display='none'" alt="Track artwork"><span class="art-play" data-play="${s.id}">▶</span></span>`;
}
// Global handler: clicking a cover's play overlay plays that song immediately,
// without triggering the row's normal select behaviour (capture phase + stopPropagation).
// It builds a queue from the other rows in the same list so next/prev work too.
document.addEventListener('click',e=>{
  const btn=e.target.closest('.art-play');
  if(!btn)return;
  e.stopPropagation();e.preventDefault();
  const id=btn.dataset.play;
  if(!id)return;
  const row=btn.closest('.song-row');
  // Songs shown in search results (data-saavn / data-radio) start a RADIO:
  // play just this song and auto-queue related suggestions, NOT the whole list.
  if(row&&(row.dataset.saavn||row.dataset.radio)){
    playRadio(id);
    return;
  }
  // Curated lists (local playlists, albums, Explore playlists) keep the list order.
  const table=btn.closest('table, .grid');
  if(table){
    const ids=[...table.querySelectorAll('.song-row')].map(r=>r.dataset.id).filter(Boolean);
    if(ids.length){
      queue=ids.slice();
      const idx=queue.indexOf(id);
      const start=idx<0?0:idx;
      if(shuffle)shuffleQueue(start);
      playSong(queue[shuffle?0:start]);
      return;
    }
  }
  playSong(id);
},true);

function attachSongRows(list){
  const ids=list.map(s=>s.id);
  const bind=nodes=>{
    (nodes||currentGridRows()).forEach(row=>{
      const id=row.dataset.id;
      row.ondblclick=()=>playByList(ids,ids.indexOf(id));
      row.onclick=e=>{
        if(e.target.dataset.love){toggleLove(id,e.target);return;}
        if(e.ctrlKey||e.metaKey){
          selectedSongs.has(id)?selectedSongs.delete(id):selectedSongs.add(id);
          row.classList.toggle('selected',selectedSongs.has(id));
        }else{
          selectedSongs.clear();selectedSongs.add(id);
          // Touch only the rows that actually change. This previously re-scanned
          // every row in the view on every single click.
          document.querySelectorAll('.song-row.selected').forEach(r=>{if(r!==row)r.classList.remove('selected');});
          row.classList.add('selected');
        }
      };
      row.oncontextmenu=e=>{e.preventDefault();showSongContext(e,id);};
      row.ondragstart=e=>{e.dataTransfer.setData('songId',id);};
    });
  };
  _gridChunkDone=bind;   // keep later chunks wired up as they land
  bind();
}
function toggleLove(id,el){
  if(!id)return;
  const wasLoved=!!loves[id];
  loves[id]=!wasLoved;
  if(!loves[id])delete loves[id];
  saveAll();
  const target=el||document.getElementById('pbHeart')||document.getElementById('npHeart');
  if(el){
    setHeartIcon(el,loves[id]);
    el.classList.add('pop');
    setTimeout(()=>el.classList.remove('pop'),400);
  }
  if(loves[id])heartBurst(target);
  else brokenHeartBurst(target);
  if(queue[currentIndex]===id)updateHeartUI(id);
  document.querySelectorAll(`.heart[data-love="${CSS.escape(id)}"]`).forEach(h=>setHeartIcon(h,loves[id]));
  if((currentView==='liked'||(currentView==='playlist'&&currentParam==='liked'))&&!loves[id])setTimeout(()=>renderPlaylist('liked'),350);
  renderPlaylistSidebar();
}
function floatHearts(el,symbol,color,count,split=false){
  if(!el)return;
  const r=el.getBoundingClientRect();
  for(let i=0;i<count;i++){
    const h=document.createElement('div');
    h.textContent=symbol;
    h.style.cssText=`position:fixed;left:${r.left+r.width/2}px;top:${r.top+r.height/2}px;color:${color};pointer-events:none;z-index:9999;font-size:${split?18:14}px;transition:.9s cubic-bezier(.2,.7,.2,1);text-shadow:0 6px 18px rgba(0,0,0,.35);`;
    document.body.appendChild(h);
    const x=(Math.random()-0.5)*72;
    const y=split?(18+Math.random()*34):(-34-Math.random()*48);
    const rot=(Math.random()-0.5)*70;
    requestAnimationFrame(()=>{h.style.transform=`translate(${x}px,${y}px) rotate(${rot}deg) scale(${split?0.85+Math.random()*0.25:1.15})`;h.style.opacity='0';});
    setTimeout(()=>h.remove(),950);
  }
}
function heartBurst(el){floatHearts(el,'\u2665','var(--color-accent)',7,false);}
function brokenHeartBurst(el){floatHearts(el,'\u{1F494}','#ff6b7a',5,true);}
function renderAlbums(){
  const albums={};songs.forEach(s=>{const k=s.album+'|'+s.artist;if(!albums[k])albums[k]={album:s.album,artist:s.artist,art:s.art,songs:[]};albums[k].songs.push(s);});
  let h=`<div class="view-title">Albums</div><div class="grid">`;
  Object.values(albums).forEach(a=>{h+=cardHTML(a.art,a.album,a.artist,`setView('album',${jsStr(a.album+'|'+a.artist)})`);});
  h+=`</div>`;main.innerHTML=h;
}
function renderAlbumDetail(key){
  // Key is album+'|'+artist; album names may themselves contain '|', so split
  // from the right: last segment is the artist, the rest is the album.
  const parts=key.split('|');
  const artist=parts.pop();
  const album=parts.join('|');
  const list=songs.filter(s=>s.album===album&&s.artist===artist).sort((a,b)=>(a.track||0)-(b.track||0));
  const total=list.reduce((s,x)=>s+(x.duration||0),0);
  let h=`<div class="album-detail"><img class="big-art" src="${list[0]?.art}" alt="Playlist cover artwork">
    <div class="info"><h2>${esc(album)}</h2><div class="meta">${esc(artist)}</div>
    <div class="sub">${list[0]?.genre||''} · ${list[0]?.year||''} · ${list.length} songs · ${fmt(total)}</div>
    <button class="pill-btn accent" onclick="playByList(${JSON.stringify(list.map(s=>s.id)).replace(/"/g,'&quot;')},0)">▶ Play</button>
    <button class="pill-btn" onclick="shuffle=true;updatePlayUI();playByList(${JSON.stringify(list.map(s=>s.id)).replace(/"/g,'&quot;')},0)">⇄ Shuffle</button>
    </div></div>`+songGridHTML(list);
  main.innerHTML=h;attachSongRows(list);highlightPlaying();
}
const ARTIST_CATALOG=[
  'Arijit Singh','Shreya Ghoshal','Pritam','A.R. Rahman','Diljit Dosanjh','Karan Aujla','AP Dhillon',
  'Sidhu Moose Wala','Badshah','Jubin Nautiyal','Neha Kakkar','Sonu Nigam','Lata Mangeshkar',
  'Kishore Kumar','Kumar Sanu','Udit Narayan','Atif Aslam','KK','Yo Yo Honey Singh','Anuv Jain',
  'Vishal-Shekhar','Rahat Fateh Ali Khan','Sunidhi Chauhan','Sachet-Parampara','Anirudh Ravichander','Taylor Swift',
  'Ed Sheeran','The Weeknd','Dua Lipa','Billie Eilish','Ariana Grande','Drake','BTS','Coldplay'
].map(name=>({name,query:name}));
let artistThumbs=LS.get('artist_thumbs',{});
let artistThumbSources=LS.get('artist_thumb_sources',{});
// Artists already attempted this session — stops re-running the full multi-source
// lookup on every Artists render for artists no source has an image for.
const artistThumbTried=new Set();
let artistSearchToken=0;
let artistDetailToken=0;
const ARTIST_IMAGE_OVERRIDES={
  'bts':'https://r2.theaudiodb.com/images/media/artist/thumb/satbvr1633793922.jpg',
  'sachet-parampara':'https://c.saavncdn.com/artists/Sachet-Parampara_20190221095720_500x500.jpg',
  'sachet tandon':'https://c.saavncdn.com/artists/Sachet_Tandon_20191129105330_500x500.jpg',
  'parampara tandon':'https://c.saavncdn.com/artists/Parampara_Thakur_20191130070743_500x500.jpg'
};
function artistKey(name){
  return String(name||'').trim().toLowerCase();
}
const ARTIST_SEARCH_ALIASES={
  'anirudh ravichander':['anirudh','anirudh ranvichandra','anirudh ravichandra','anirudh ravichandran','anirudh ravichander'],
  'sachet-parampara':['sachet parampara','sachet-parampara','sachet tandon parampara','sachet parampara tandon']
};
function artistSearchText(a){
  const key=artistKey(a.name);
  return [a.name,a.query,...(ARTIST_SEARCH_ALIASES[key]||[])].join(' ').toLowerCase();
}
function artistSearchScore(a,term){
  const text=artistSearchText(a);
  const name=String(a.name||'').toLowerCase();
  const q=String(term||'').trim().toLowerCase();
  let score=0;
  if(name===q)score+=120;
  else if(name.startsWith(q))score+=90;
  else if(text.includes(q))score+=55;
  if(ARTIST_CATALOG.some(x=>artistKey(x.name)===artistKey(a.name)))score+=25;
  score+=(a.local||0)*2;
  if(/[,&]/.test(a.name))score-=12;
  score-=Math.min(20,Math.max(0,String(a.name||'').length-24));
  return score;
}
function artistCardHTML(a){
  const meta=a.local?`${a.local} local + ${a.source||'Free API'}`:(a.source||'Free API');
  return `<div class="artist-card" data-online-artist="${esc(a.name)}">
    <div class="artist-photo" style="--artist-gradient:${artistColor(a.name)}"><span class="artist-initial">${esc(a.name[0]||'?')}</span></div>
    <div><div class="artist-name">${esc(a.name)}</div><div class="artist-meta">${esc(meta)}</div></div>
  </div>`;
}
function bindArtistCards(scope=main){
  scope.querySelectorAll('[data-online-artist]').forEach(card=>{
    card.onclick=()=>setView('artistOnline',card.dataset.onlineArtist);
  });
}
/* Clean stale/invalid cached thumbs so they get re-fetched */
(function(){let dirty=false;Object.keys(artistThumbs).forEach(k=>{
  const v=artistThumbs[k];
  if(!v||typeof v!=='string'||v.trim()===''||v.startsWith('data:')||/artist-default|song-default|album-default|d41d8cd98f00b204e9800998ecf8427e/i.test(v)){
    delete artistThumbs[k];delete artistThumbSources[k];dirty=true;
  }
});
Object.keys(artistThumbs).forEach(k=>{
  const override=ARTIST_IMAGE_OVERRIDES[artistKey(k)];
  if(override&&artistThumbs[k]!==override){
    artistThumbs[k]=override;artistThumbSources[k]='override';dirty=true;
  }
});
Object.keys(ARTIST_IMAGE_OVERRIDES).forEach(k=>{
  const catalog=ARTIST_CATALOG.find(a=>artistKey(a.name)===k);
  if(catalog&&artistThumbs[catalog.name]!==ARTIST_IMAGE_OVERRIDES[k]){
    artistThumbs[catalog.name]=ARTIST_IMAGE_OVERRIDES[k];artistThumbSources[catalog.name]='override';dirty=true;
  }
});
if(dirty){LS.set('artist_thumbs',artistThumbs);LS.set('artist_thumb_sources',artistThumbSources);}})();
function artistColor(name){
  const hue=Math.abs(hashCode(name))%360;
  return `linear-gradient(135deg,hsl(${hue},62%,44%),hsl(${(hue+42)%360},64%,27%))`;
}
function artistNames(raw){
  const parts=String(raw||'Unknown Artist').split(/\s*(?:,|;|&|\bfeat\.|\bft\.)\s*/i).map(s=>s.trim()).filter(Boolean);
  return parts.length?parts:['Unknown Artist'];
}
function artistMatches(raw,name){
  const needle=String(name||'').toLowerCase();
  return artistNames(raw).some(a=>a.toLowerCase()===needle)||String(raw||'').toLowerCase()===needle;
}
function localArtistSongs(name){
  return songs.filter(s=>!s.online&&artistMatches(s.artist,name));
}
function localArtistThumb(name){
  return localArtistSongs(name).find(s=>s.art)?.art||'';
}
function setArtistCardThumb(card,url,fallbackUrl){
  if(!card||!url)return;
  const safeUrl=String(url).replace(/"/g,'%22');
  const photo=card.querySelector('.artist-photo');
  if(!photo)return;
  const gradient=artistColor(card.dataset.onlineArtist);
  photo.style.backgroundImage=`url("${safeUrl}"),${gradient}`;
  let img=photo.querySelector('img');
  if(!img){
    img=document.createElement('img');
    img.alt='Artist photo';
    img.decoding='async';
      photo.appendChild(img);
    }
  const safeFallback=fallbackUrl||'';
  img.dataset.fallback=safeFallback;
  img.onerror=()=>{
    if(img.dataset.fallback&&img.dataset.used!=='1'){
      img.dataset.used='1';
      const fb=img.dataset.fallback;
      photo.style.backgroundImage=`url("${String(fb).replace(/"/g,'%22')}"),${gradient}`;
      img.src=fb;
      return;
    }
    photo.classList.remove('has-image');
    photo.style.backgroundImage=gradient;
  };
  img.dataset.used='0';
  img.onload=()=>photo.classList.add('has-image');
  img.src=url;
}
function saavnDefaultImage(url){
  return /artist-default|song-default|album-default/i.test(String(url||''));
}
function invalidArtistThumb(url){
  if(!url||typeof url!=='string'||url.trim()==='')return true;
  if(url.startsWith('data:'))return true;
  return /d41d8cd98f00b204e9800998ecf8427e|artist-default|song-default|album-default/i.test(url);
}
function generatedArtistImage(name){
  const hue=Math.abs(hashCode(name))%360;
  const label=String(name||'?').trim().slice(0,1).toUpperCase()||'?';
  const svg=`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 500">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop stop-color="hsl(${hue},70%,48%)"/><stop offset="1" stop-color="hsl(${(hue+42)%360},72%,26%)"/>
    </linearGradient></defs>
    <rect width="500" height="500" fill="url(#g)"/>
    <circle cx="250" cy="185" r="72" fill="rgba(255,255,255,.28)"/>
    <path d="M112 430c24-86 82-130 138-130s114 44 138 130" fill="rgba(255,255,255,.24)"/>
    <text x="250" y="274" text-anchor="middle" font-family="Arial,Helvetica,sans-serif" font-size="112" font-weight="900" fill="white" opacity=".92">${label}</text>
  </svg>`;
  return 'data:image/svg+xml;charset=UTF-8,'+encodeURIComponent(svg);
}
function bestDeezerArtistImage(artist,json){
  const results=Array.isArray(json?.data)?json.data:[];
  const target=String(artist||'').toLowerCase();
  const ranked=results.slice().sort((a,b)=>(b.nb_fan||0)-(a.nb_fan||0));
  const exact=ranked.find(r=>String(r.name||'').toLowerCase()===target);
  const item=exact||ranked.find(r=>!invalidArtistThumb(r.picture_xl||r.picture_big||r.picture_medium));
  const image=item?.picture_xl||item?.picture_big||item?.picture_medium||'';
  return invalidArtistThumb(image)?'':image;
}
async function fetchDeezerArtistThumb(artist){
  const url='https://api.deezer.com/search/artist?q='+encodeURIComponent(artist)+'&limit=5';
  if(window.wavelyDesktop?.fetchJson){
    return bestDeezerArtistImage(artist,await window.wavelyDesktop.fetchJson(url));
  }
  const res=await fetchWithTimeout(url,10000);
  if(!res.ok)throw new Error('Deezer HTTP '+res.status);
  return bestDeezerArtistImage(artist,await res.json());
}
async function fetchSaavnArtistThumb(artist){
  const json=await saavnFetch('/search/artists?query='+encodeURIComponent(artist)+'&limit=5');
  const results=saavnResultArray(json);
  const raw=results.find(r=>String(r.name||r.title||'').toLowerCase()===artist.toLowerCase()&&!saavnDefaultImage(pickBest(r.image)))||
    results.find(r=>pickBest(r.image)&&!saavnDefaultImage(pickBest(r.image)));
  return raw?pickBest(raw.image):'';
}
async function fetchSaavnSongArtistThumb(artist){
  const json=await saavnFetch('/search/songs?query='+encodeURIComponent(artist)+'&limit=8');
  const results=saavnResultArray(json);
  const raw=results.find(r=>artistMatches(saavnArtists(r),artist)&&pickBest(r.image)&&!saavnDefaultImage(pickBest(r.image)))||
    results.find(r=>pickBest(r.image)&&!saavnDefaultImage(pickBest(r.image)));
  return raw?pickBest(raw.image):'';
}
function bestItunesArtwork(artist,json){
  const results=Array.isArray(json?.results)?json.results:[];
  const target=String(artist||'').toLowerCase();
  const exact=results.find(r=>String(r.artistName||'').toLowerCase()===target&&r.artworkUrl100);
  const item=exact||results.find(r=>r.artworkUrl100);
  return item?.artworkUrl100?String(item.artworkUrl100).replace(/100x100bb\.(jpg|png)$/,'600x600bb.$1'):'';
}
async function fetchItunesArtistThumb(artist){
  const url='https://itunes.apple.com/search?term='+encodeURIComponent(artist)+'&media=music&entity=song&limit=10';
  if(window.wavelyDesktop?.fetchJson){
    return bestItunesArtwork(artist,await window.wavelyDesktop.fetchJson(url));
  }
  const res=await fetchWithTimeout(url,10000);
  if(!res.ok)throw new Error('iTunes HTTP '+res.status);
  return bestItunesArtwork(artist,await res.json());
}

//=================== ITUNES SONG COVERS (DEFAULT COVER SOURCE) ===================
// iTunes is the primary cover-art source: it serves square artwork up to
// 3000x3000, far above JioSaavn's 500x500. On play we look up the track by
// title+artist and upgrade the now-playing artwork; JioSaavn's image remains the
// automatic fallback whenever iTunes has no match. Toggle via localStorage
// 'prefer_itunes_covers' (default on).
let PREFER_ITUNES_COVERS=LS.get('prefer_itunes_covers',true);
const itunesArtCache={}; // songId -> url ('' means "looked up, no match")

// Fetch the highest-res iTunes artwork for a title+artist. `size` is the square
// edge requested from the CDN (it caps at ~3000). Returns '' on any miss/error.
async function fetchItunesSongArt(title,artist,size=1200){
  const term=[title,artist].filter(Boolean).join(' ').trim();
  if(!term)return '';
  const url='https://itunes.apple.com/search?term='+encodeURIComponent(term)+'&media=music&entity=song&limit=15';
  let json;
  try{
    if(window.wavelyDesktop?.fetchJson)json=await window.wavelyDesktop.fetchJson(url);
    else{const res=await fetchWithTimeout(url,10000);if(!res.ok)return '';json=await res.json();}
  }catch(e){return '';}
  const results=Array.isArray(json?.results)?json.results:[];
  if(!results.length)return '';
  const norm=s=>String(s||'').toLowerCase().trim();
  const t=norm(title), primaryArtist=norm(String(artist||'').split(',')[0]);
  // Prefer an exact title + shared artist, then exact title, then partial title.
  const pick=results.find(r=>norm(r.trackName)===t&&primaryArtist&&norm(r.artistName).includes(primaryArtist)&&r.artworkUrl100)
    ||results.find(r=>norm(r.trackName)===t&&r.artworkUrl100)
    ||results.find(r=>norm(r.trackName).includes(t)&&r.artworkUrl100)
    ||results.find(r=>r.artworkUrl100);
  if(!pick?.artworkUrl100)return '';
  // The 100x100 thumb URL ends in /<W>x<H>bb.jpg — swap the size for max quality.
  return String(pick.artworkUrl100).replace(/\/\d+x\d+bb\.(jpg|png)$/,'/'+size+'x'+size+'bb.$1');
}

// Push a resolved artwork URL onto a song and, if it is still the active track,
// refresh every on-screen cover + the accent colors without reloading lyrics.
function refreshArtEverywhere(song,url){
  const cur=currentSong();
  if(cur&&cur.id===song.id){
    ['npArt','pbArt','mpArt'].forEach(id=>{const el=document.getElementById(id);if(el)el.src=url;});
    const lyrCover=document.getElementById('lyricsCoverArt');if(lyrCover)lyrCover.src=url;
    const lyrBg=document.getElementById('lyricsBg');if(lyrBg)lyrBg.style.backgroundImage=`url(${url})`;
    updateColorsFromArt(url);
    syncPipMiniPlayer();
    updateMediaSession(song);
  }
}
function applyItunesArt(song,url){
  if(!song||!url)return;
  if(!song._origArt)song._origArt=song.art; // keep the original so the provider can be switched back
  song.art=url;
  song._itunesArt=true;
  refreshArtEverywhere(song,url);
}
// Ctrl+P: switch the cover provider between iTunes high-res and the original
// (JioSaavn / embedded file art) — applies to the current song immediately and
// persists as the default for every song after.
function cycleCoverProvider(){
  PREFER_ITUNES_COVERS=!PREFER_ITUNES_COVERS;
  LS.set('prefer_itunes_covers',PREFER_ITUNES_COVERS);
  const song=currentSong();
  if(PREFER_ITUNES_COVERS){
    toast('Cover provider: iTunes (high-res)');
    if(song){
      const cached=itunesArtCache[song.id];
      if(song._itunesArt&&song.art){refreshArtEverywhere(song,song.art);}
      else if(cached){applyItunesArt(song,cached);}
      else{song._itunesArt=false;upgradeArtToItunes(song);}
    }
  }else{
    toast('Cover provider: Original (JioSaavn / file)');
    if(song&&song._itunesArt&&song._origArt){
      song.art=song._origArt;
      song._itunesArt=false;
      refreshArtEverywhere(song,song.art);
    }
  }
}

// Default cover pipeline: upgrade a song's artwork to iTunes high-res once,
// caching the result (including misses) so replays never re-hit the network.
async function upgradeArtToItunes(song){
  if(!PREFER_ITUNES_COVERS||!song||song._itunesArt)return;
  const cached=itunesArtCache[song.id];
  if(cached!==undefined){if(cached)applyItunesArt(song,cached);return;}
  const url=await fetchItunesSongArt(song.title,song.artist,1200);
  itunesArtCache[song.id]=url||'';
  if(url)applyItunesArt(song,url);
}

// ---- Local-file cover backfill ----
// Imported files with no embedded artwork fall back to a generated SVG placeholder.
// For those (local files ONLY), fetch a real cover from iTunes by title+artist and
// persist it, so the Local Files library shows proper album art.
const localCoverTried=new Set();
function isLocalFileSong(s){return !!s&&typeof s.id==='string'&&s.id.startsWith('song_');}
function isPlaceholderArt(art){return !art||/^data:image\/svg/i.test(String(art));}
async function ensureLocalCover(song){
  if(!isLocalFileSong(song)||!isPlaceholderArt(song.art)||localCoverTried.has(song.id))return false;
  localCoverTried.add(song.id);
  const url=await fetchItunesSongArt(song.title,song.artist,600);
  if(!url)return false;
  song.art=url;                       // remote iTunes URL becomes the file's cover
  return true;
}
// Backfill covers for all local files that still show a placeholder. Fetches
// sequentially (gentle on the iTunes API), then saves + refreshes the UI once.
async function backfillLocalCovers(){
  const need=localFileList().filter(s=>isPlaceholderArt(s.art)&&!localCoverTried.has(s.id));
  if(!need.length)return;
  let changed=false;
  for(const s of need){ if(await ensureLocalCover(s))changed=true; }
  if(changed){
    saveSongs();
    if(currentView==='local'||currentView==='songs'||currentView==='albums')render(currentView,currentParam);
    const cur=currentSong();
    if(cur&&queue[currentIndex]===cur.id)updateNowPlaying(cur);
  }
}


function bestWikipediaArtistImage(artist,json){
  const pages=Object.values(json?.query?.pages||{});
  const target=String(artist||'').toLowerCase();
  const exact=pages.find(p=>String(p.title||'').toLowerCase()===target&&p.thumbnail?.source);
  const likely=pages.find(p=>/singer|musician|composer|artist|rapper|band/i.test(String(p.description||''))&&p.thumbnail?.source);
  const item=exact||likely||pages.find(p=>p.thumbnail?.source);
  return item?.thumbnail?.source||'';
}
async function fetchWikipediaArtistThumb(artist){
  const url='https://en.wikipedia.org/w/api.php?action=query&format=json&generator=search&gsrsearch='+
    encodeURIComponent(`${artist} musician singer`)+'&gsrlimit=5&prop=pageimages|description&pithumbsize=700';
  if(window.wavelyDesktop?.fetchJson){
    return bestWikipediaArtistImage(artist,await window.wavelyDesktop.fetchJson(url));
  }
  const res=await fetchWithTimeout(url,10000);
  if(!res.ok)throw new Error('Wikipedia HTTP '+res.status);
  return bestWikipediaArtistImage(artist,await res.json());
}
function bestAudioDbArtistImage(json){
  const artists=Array.isArray(json?.artists)?json.artists:[];
  const item=artists.find(a=>a.strArtistThumb)||artists[0];
  return item?.strArtistThumb||item?.strArtistFanart||item?.strArtistClearart||'';
}
async function fetchAudioDbArtistThumb(artist){
  const url='https://www.theaudiodb.com/api/v1/json/2/search.php?s='+encodeURIComponent(artist);
  if(window.wavelyDesktop?.fetchJson){
    return bestAudioDbArtistImage(await window.wavelyDesktop.fetchJson(url));
  }
  const res=await fetchWithTimeout(url,10000);
  if(!res.ok)throw new Error('TheAudioDB HTTP '+res.status);
  return bestAudioDbArtistImage(await res.json());
}
function wikimediaFilePath(file){
  return file?'https://commons.wikimedia.org/wiki/Special:FilePath/'+encodeURIComponent(file)+'?width=700':'';
}
async function fetchWikidataArtistThumb(artist){
  const searchUrl='https://www.wikidata.org/w/api.php?action=wbsearchentities&origin=*&search='+
    encodeURIComponent(artist)+'&language=en&format=json&limit=5';
  const searchJson=window.wavelyDesktop?.fetchJson?await window.wavelyDesktop.fetchJson(searchUrl):
    await fetchWithTimeout(searchUrl,10000).then(r=>{if(!r.ok)throw new Error('Wikidata HTTP '+r.status);return r.json();});
  const target=String(artist||'').toLowerCase();
  const item=(searchJson.search||[]).find(x=>String(x.label||'').toLowerCase()===target)||(searchJson.search||[])[0];
  if(!item?.id)return '';
  const entityUrl='https://www.wikidata.org/wiki/Special:EntityData/'+encodeURIComponent(item.id)+'.json';
  const entityJson=window.wavelyDesktop?.fetchJson?await window.wavelyDesktop.fetchJson(entityUrl):
    await fetchWithTimeout(entityUrl,10000).then(r=>{if(!r.ok)throw new Error('Wikidata entity HTTP '+r.status);return r.json();});
  const file=entityJson.entities?.[item.id]?.claims?.P18?.[0]?.mainsnak?.datavalue?.value;
  return wikimediaFilePath(file);
}
function bestCommonsArtistImage(artist,json){
  const pages=Object.values(json?.query?.pages||{});
  const words=String(artist||'').toLowerCase().split(/\s+/).filter(w=>w.length>2);
  const imagePages=pages.filter(p=>{
    const title=String(p.title||'').toLowerCase();
    if(/\.(pdf|svg|djvu|webm|ogg|mp3)$/i.test(title))return false;
    return words.some(w=>title.includes(w))&&p.imageinfo?.[0]?.thumburl;
  });
  const item=imagePages[0];
  return item?.imageinfo?.[0]?.thumburl||item?.imageinfo?.[0]?.url||'';
}
async function fetchCommonsArtistThumb(artist){
  const url='https://commons.wikimedia.org/w/api.php?action=query&format=json&origin=*&generator=search&gsrnamespace=6&gsrsearch='+
    encodeURIComponent(`${artist} singer musician portrait`)+'&gsrlimit=8&prop=imageinfo&iiprop=url&iiurlwidth=700';
  if(window.wavelyDesktop?.fetchJson){
    return bestCommonsArtistImage(artist,await window.wavelyDesktop.fetchJson(url));
  }
  const res=await fetchWithTimeout(url,10000);
  if(!res.ok)throw new Error('Commons HTTP '+res.status);
  return bestCommonsArtistImage(artist,await res.json());
}
async function fetchFreeArtistThumb(artist){
  const override=ARTIST_IMAGE_OVERRIDES[artistKey(artist)];
  if(override)return {url:override,source:'override'};
  // All sources are queried concurrently, but results are consumed in the same
  // priority order as before — wall time drops from sum-of-timeouts (worst case
  // ~80s when early sources are down) to a single round-trip.
  const attempts=[
    ['deezer',fetchDeezerArtistThumb(artist)],
    ['theaudiodb',fetchAudioDbArtistThumb(artist)],
    ['wikidata',fetchWikidataArtistThumb(artist)],
    ['jiosaavn-artist',fetchSaavnArtistThumb(artist)],
    ['wikipedia',fetchWikipediaArtistThumb(artist)],
    ['commons',fetchCommonsArtistThumb(artist)],
    ['jiosaavn-song',fetchSaavnSongArtistThumb(artist)],
    ['itunes',fetchItunesArtistThumb(artist)]
  ].map(([source,p])=>[source,p.catch(e=>{console.warn('['+source+' artist thumb]',artist,e.message);return '';})]);
  for(const [source,p] of attempts){
    const url=await p;
    if(url)return {url,source};
  }
  const local=localArtistThumb(artist);
  if(local)return {url:local,source:'local'};
  return {url:generatedArtistImage(artist),source:'generated'};
}
async function loadArtistThumbs(artists){
  const cards=new Map([...main.querySelectorAll('[data-online-artist]')].map(card=>[card.dataset.onlineArtist,card]));
  const missing=[];
  artists.forEach(a=>{
    const card=cards.get(a.name);
    if(!card)return;
    const generated=generatedArtistImage(a.name);
    const cached=artistThumbs[a.name];
    const localArt=localArtistThumb(a.name);
    const usableCached=!invalidArtistThumb(cached);
    if(usableCached){
      setArtistCardThumb(card,cached,generated);
    } else if(localArt){
      setArtistCardThumb(card,localArt,generated);
    } else {
      /* Show the gradient + initial only, no img needed yet */
      const photo=card.querySelector('.artist-photo');
      if(photo){
        photo.style.backgroundImage=artistColor(a.name);
        photo.classList.remove('has-image');
      }
    }
    if((!usableCached||!['override','deezer','theaudiodb','wikidata','jiosaavn-artist','wikipedia','commons','itunes'].includes(artistThumbSources[a.name]))&&!artistThumbTried.has(a.name))missing.push(a);
  });
  let changed=false;
  let index=0;
  async function worker(){
    while(index<missing.length&&currentView==='artists'){
      const i=index++;
      if(i>=missing.length)break;
      const a=missing[i];
      try{
        const thumb=await fetchFreeArtistThumb(a.query);
        artistThumbTried.add(a.name);
        if(!thumb?.url||thumb.source==='generated')continue;
        artistThumbs[a.name]=thumb.url;
        artistThumbSources[a.name]=thumb.source;
        changed=true;
        const card=cards.get(a.name);
        if(card?.isConnected){
          const generated=generatedArtistImage(a.name);
          setArtistCardThumb(card,thumb.url,generated);
        }
      }catch(e){
        console.warn('[Artist free thumb]',a.name,e.message);
      }
    }
  }
  await Promise.all([worker(),worker(),worker(),worker()]);
  if(changed){
    LS.set('artist_thumbs',artistThumbs);
    LS.set('artist_thumb_sources',artistThumbSources);
  }
}
let artistThumbsDirty=false;
function mapSaavnArtist(raw){
  const name=cleanHtml(raw?.name||raw?.title||'').trim();
  if(!name)return null;
  const thumb=pickBest(raw.image);
  if(thumb&&!saavnDefaultImage(thumb)&&artistThumbs[name]!==thumb){
    artistThumbs[name]=thumb;
    artistThumbSources[name]='jiosaavn-artist';
    artistThumbsDirty=true;
  }
  return {name,query:name,local:0,source:'JioSaavn'};
}
function artistPopularityScore(raw,term){
  const name=cleanHtml(raw?.name||raw?.title||'').trim();
  const n=name.toLowerCase();
  const q=String(term||'').trim().toLowerCase();
  const thumb=pickBest(raw?.image);
  let score=0;
  if(n===q)score+=120;
  else if(n.startsWith(q))score+=90;
  else if(n.includes(q))score+=55;
  if(thumb&&!saavnDefaultImage(thumb))score+=35;
  if(raw?.role&&String(raw.role).toLowerCase().includes('artist'))score+=15;
  if(/[,&]/.test(name))score-=18;
  if(/\b(feat|ft|x)\b/i.test(name))score-=24;
  score-=Math.min(30,Math.max(0,name.length-24));
  return score;
}
async function loadOnlineArtistResults(term,existingKeys){
  const token=++artistSearchToken;
  const status=document.getElementById('artistApiStatus');
  const grid=document.getElementById('artistGrid');
  if(!term||!grid)return;
  if(status)status.textContent='Searching JioSaavn artists...';
  try{
    const json=await saavnFetch('/search/artists?query='+encodeURIComponent(term)+'&limit=30');
    if(token!==artistSearchToken||currentView!=='artists')return;
    const online=saavnResultArray(json)
      .slice()
      .sort((a,b)=>artistPopularityScore(b,term)-artistPopularityScore(a,term))
      .map(mapSaavnArtist).filter(Boolean)
      .filter(a=>{
        const key=artistKey(a.name);
        if(existingKeys.has(key))return false;
        existingKeys.add(key);
        return true;
      });
    if(!online.length){
      if(status)status.textContent=grid.children.length?'No more API artists found':'No artists found on JioSaavn';
      return;
    }
    grid.insertAdjacentHTML('beforeend',online.map(artistCardHTML).join(''));
    bindArtistCards(grid);
    loadArtistThumbs(online);
    if(status)status.textContent=`${online.length} API artist${online.length!==1?'s':''} found`;
  }catch(e){
    console.warn('[Artist API search]',e);
    if(token===artistSearchToken&&status)status.textContent='Artist API search unavailable';
  }finally{
    if(token===artistSearchToken&&artistThumbsDirty){
      artistThumbsDirty=false;
      LS.set('artist_thumbs',artistThumbs);
      LS.set('artist_thumb_sources',artistThumbSources);
    }
  }
}
function renderArtists(filter=''){
  const term=String(filter||'').trim().toLowerCase();
  if(!term)artistSearchToken++;
  const localCounts={};
  songs.filter(s=>!s.online).forEach(s=>{
    artistNames(s.artist).forEach(name=>{localCounts[name]=(localCounts[name]||0)+1;});
  });
  const seen=new Set();
  const artists=ARTIST_CATALOG.map(a=>({name:a.name,query:a.query,local:localCounts[a.name]||0}));
  artists.forEach(a=>seen.add(a.name.toLowerCase()));
  Object.keys(localCounts).sort().forEach(name=>{
    if(!seen.has(name.toLowerCase()))artists.push({name,query:name,local:localCounts[name]});
  });
  let visible=term?artists.filter(a=>artistSearchText(a).includes(term)).sort((a,b)=>artistSearchScore(b,term)-artistSearchScore(a,term)):artists;
  if(term&&!visible.length)visible=[{name:String(filter||'').trim(),query:String(filter||'').trim(),local:0,source:'Search API'}];
  let h=`<div class="view-title">${term?`Artists: "${esc(filter)}"`:'Artists'}</div>`;
  if(term)h+=`<div id="artistApiStatus" style="font-size:12px;opacity:.85;font-weight:700;text-transform:uppercase;letter-spacing:.5px;margin:-8px 0 14px">Searching API artists...</div>`;
  if(!visible.length){
    main.innerHTML=h+`<div class="empty" style="height:auto;padding:50px 0">
      <div class="big-ico">🔍</div><h2>No artists found</h2>
      <p>Try another artist name.</p></div>`;
    return;
  }
  h+=`<div class="grid artist-grid" id="artistGrid">`;
  visible.forEach(a=>{h+=artistCardHTML(a);});
  h+=`</div>`;
  main.innerHTML=h;
  bindArtistCards(main);
  loadArtistThumbs(visible);
  if(term){
    const existingKeys=new Set(visible.map(a=>artistKey(a.name)));
    loadOnlineArtistResults(filter,existingKeys);
  }
}
async function renderArtistOnline(artist){
  const token=++artistDetailToken;
  artist=artist||'Arijit Singh';
  const local=localArtistSongs(artist);
  const heroArt=artistThumbs[artist]||localArtistThumb(artist)||'';
  // The hero image gets its own blurred layer (filter:blur on the layer itself).
  // The old approach used backdrop-filter on an inset:0 overlay, which in Chromium
  // can bleed past the rounded/overflow-hidden hero while #main scrolls and made
  // the song list below look blurred.
  const heroImg=heroArt?`<div style="position:absolute;inset:0;background-image:url(&quot;${String(heroArt).replace(/"/g,'%22')}&quot;);background-size:cover;background-position:center;filter:blur(2px);transform:scale(1.05)"></div>`:'';
  main.innerHTML=`<div style="height:220px;border-radius:14px;margin-bottom:18px;background:${artistColor(artist)};
    position:relative;overflow:hidden;display:flex;align-items:flex-end;padding:20px">
    ${heroImg}
    <div style="position:absolute;inset:0;background:linear-gradient(180deg,rgba(0,0,0,.08),rgba(0,0,0,.72))"></div>
    <div style="position:relative">
      <div style="font-size:12px;opacity:.85;font-weight:800;text-transform:uppercase;letter-spacing:.6px">Artist</div>
      <h2 style="font-size:40px;font-weight:900">${esc(artist)}</h2>
    </div>
  </div>
  <div class="genre-actions">
    <button class="pill-btn" id="artistBack" style="margin:0">Back to Artists</button>
    ${local.length?`<button class="pill-btn accent" id="artistLocalPlay" style="margin:0">Play Local (${local.length})</button>`:''}
    <span style="font-size:12px;opacity:.85;font-weight:700;text-transform:uppercase;letter-spacing:.5px">JioSaavn artist songs</span>
  </div>
  <div id="saavnResultsBox">
    <div class="empty" style="height:auto;padding:50px 0">
      <div style="font-size:50px;animation:spin 1s linear infinite;display:inline-block">⏳</div>
      <h2 style="margin-top:14px">Loading ${esc(artist)} songs…</h2>
      <p style="opacity:.85;font-size:13px">Connecting to JioSaavn</p>
    </div>
  </div>`;
  document.getElementById('artistBack')?.addEventListener('click',()=>setView('artists',document.getElementById('searchInput')?.value||''));
  document.getElementById('artistLocalPlay')?.addEventListener('click',()=>playByList(local.map(s=>s.id),0));
  try{
    const json=await saavnFetch('/search/songs?query='+encodeURIComponent(artist)+'&limit=40');
    if(token!==artistDetailToken||currentView!=='artistOnline')return;
    const results=saavnResultArray(json);
    const mapped=results.map(mapSaavnSong);
    saavnResults=mapped.filter(s=>s.streamUrl);
    saavnQueue=saavnResults.map(s=>s.id);
    if(!saavnResults.length){
      document.getElementById('saavnResultsBox').innerHTML=`<div class="empty" style="height:auto;padding:40px 0">
        <div class="big-ico">🔍</div><h2>No playable songs found</h2>
        <p>Try another artist or change the JioSaavn API URL from settings.</p></div>`;
      return;
    }
    renderSaavnResults();
  }catch(e){
    if(token!==artistDetailToken||currentView!=='artistOnline')return;
    console.error('[Artist Saavn]',e);
    const box=document.getElementById('saavnResultsBox');
    if(box)box.innerHTML=`<div class="empty" style="height:auto;padding:40px 0">
      <div class="big-ico"><svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg></div>
      <h2>Couldn't load ${esc(artist)}</h2>
      <p style="max-width:440px;margin-top:6px">${esc(e.message)}</p>
      <button class="pill-btn accent" id="artistRetry">Retry</button>
    </div>`;
    document.getElementById('artistRetry')?.addEventListener('click',()=>renderArtistOnline(artist));
  }
}
function renderArtist(artist){
  const list=songs.filter(s=>s.artist===artist);
  const top=list.slice().sort((a,b)=>(playCounts[b.id]||0)-(playCounts[a.id]||0)).slice(0,5);
  const albums={};list.forEach(s=>{if(!albums[s.album])albums[s.album]=s;});
  const col=`hsl(${hashCode(artist)%360},60%,40%)`;
  const heroArt=list[0]?.art?`<div style="position:absolute;inset:0;background-image:url(&quot;${String(list[0].art).replace(/"/g,'%22')}&quot;);background-size:cover;background-position:center;filter:blur(20px);transform:scale(1.3)"></div>`:'';
  let h=`<div style="height:200px;border-radius:14px;margin-bottom:18px;background:linear-gradient(135deg,${col},#111);
    display:flex;align-items:flex-end;padding:20px;position:relative;overflow:hidden;">
    ${heroArt}
    <div style="position:absolute;inset:0;background:rgba(0,0,0,0.4)"></div>
    <h2 style="font-size:38px;font-weight:900;position:relative">${esc(artist)}</h2></div>`;
  h+=`<button class="pill-btn accent" onclick="playByList(${JSON.stringify(list.map(s=>s.id)).replace(/"/g,'&quot;')},0)">▶ Play</button>`;
  h+=`<div class="row-section"><div class="row-head"><h3>Top Songs</h3></div>`+songGridHTML(top)+`</div>`;
  h+=`<div class="row-section"><div class="row-head"><h3>Albums</h3></div><div class="grid">`;
  Object.values(albums).forEach(s=>h+=cardHTML(s.art,s.album,s.year||'',`setView('album',${jsStr(s.album+'|'+artist)})`));
  h+=`</div></div>`;main.innerHTML=h;attachSongRows(top);highlightPlaying();
}
const GENRE_CATALOG=[
  {name:'Hindi',query:'hindi hits'},{name:'Bollywood',query:'bollywood hits'},{name:'Punjabi',query:'punjabi songs'},
  {name:'Tamil',query:'tamil hits'},{name:'Telugu',query:'telugu hits'},{name:'Malayalam',query:'malayalam hits'},
  {name:'Kannada',query:'kannada hits'},{name:'Bengali',query:'bengali hits'},{name:'Marathi',query:'marathi songs'},
  {name:'Gujarati',query:'gujarati songs'},{name:'Pop',query:'pop hits'},{name:'Romance',query:'romantic songs'},
  {name:'Party',query:'party songs'},{name:'Dance',query:'dance hits'},{name:'Hip Hop',query:'hip hop songs'},
  {name:'Electronic',query:'electronic dance music'},{name:'Rock',query:'rock songs'},{name:'Indie',query:'indie songs'},
  {name:'Lo-Fi',query:'lofi songs'},{name:'Retro',query:'retro bollywood'},{name:'Ghazal',query:'ghazal'},
  {name:'Sufi',query:'sufi songs'},{name:'Devotional',query:'bhakti songs'},{name:'Classical',query:'classical songs'},
  {name:'Workout',query:'workout songs'},{name:'Focus',query:'focus music'},{name:'Chill',query:'chill songs'},
  {name:'Jazz',query:'jazz songs'},{name:'Sad',query:'sad songs'},{name:'Trending',query:'trending songs'}
];
let genreThumbs=LS.get('genre_thumbs',{});
function genreColor(name){
  const hue=Math.abs(hashCode(name))%360;
  return `linear-gradient(135deg,hsl(${hue},68%,46%),hsl(${(hue+54)%360},70%,31%))`;
}
function genreQuery(name){
  const item=GENRE_CATALOG.find(g=>g.name.toLowerCase()===String(name||'').toLowerCase());
  return item?.query||`${name} songs`;
}
function saavnResultArray(json){
  if(Array.isArray(json?.data?.results))return json.data.results;
  if(Array.isArray(json?.results))return json.results;
  if(Array.isArray(json?.data?.songs?.results))return json.data.songs.results;
  if(Array.isArray(json))return json;
  return [];
}
function setGenreCardThumb(card,url){
  if(!card||!url)return;
  const safeUrl=String(url).replace(/"/g,'%22');
  card.style.setProperty('--genre-image',`url("${safeUrl}")`);
}
function localGenreThumb(name){
  const song=songs.find(s=>!s.online&&(s.genre||'Unknown').toLowerCase()===String(name).toLowerCase()&&s.art);
  return song?.art||'';
}
async function loadGenreThumbs(genres){
  const cards=new Map([...main.querySelectorAll('[data-online-genre]')].map(card=>[card.dataset.onlineGenre,card]));
  const missing=[];
  genres.forEach(g=>{
    const card=cards.get(g.name);
    if(!card)return;
    const localArt=localGenreThumb(g.name);
    const cached=genreThumbs[g.name];
    const thumb=localArt||cached;
    if(thumb)setGenreCardThumb(card,thumb);
    if(!localArt&&!cached)missing.push(g);
  });
  let changed=false;
  let index=0;
  async function worker(){
    while(index<missing.length&&currentView==='genres'){
      const g=missing[index++];
      try{
        const json=await saavnFetch('/search/songs?query='+encodeURIComponent(g.query)+'&limit=3');
        const raw=saavnResultArray(json).find(item=>pickBest(item?.image));
        const thumb=raw?pickBest(raw.image):'';
        if(!thumb)continue;
        genreThumbs[g.name]=thumb;
        changed=true;
        const card=cards.get(g.name);
        if(card?.isConnected)setGenreCardThumb(card,thumb);
      }catch(e){
        console.warn('[Genre thumb]',g.name,e.message);
      }
    }
  }
  await Promise.all([worker(),worker(),worker(),worker()]);
  if(changed)LS.set('genre_thumbs',genreThumbs);
}
function renderGenres(){
  const localCounts={};
  songs.filter(s=>!s.online).forEach(s=>{const g=s.genre||'Unknown';localCounts[g]=(localCounts[g]||0)+1;});
  const seen=new Set();
  const genres=GENRE_CATALOG.map(g=>({name:g.name,query:g.query,local:localCounts[g.name]||0,online:true}));
  genres.forEach(g=>seen.add(g.name.toLowerCase()));
  Object.keys(localCounts).sort().forEach(name=>{
    if(!seen.has(name.toLowerCase()))genres.push({name,query:`${name} songs`,local:localCounts[name],online:true});
  });
  let h=`<div class="view-title">Genres</div><div class="grid genre-grid">`;
  genres.forEach(g=>{
    const meta=g.local?`${g.local} local + JioSaavn`:'JioSaavn';
    h+=`<div class="genre-card" data-online-genre="${esc(g.name)}" style="--genre-gradient:${genreColor(g.name)}">
      <span>${esc(g.name)}</span><span class="genre-meta">${esc(meta)}</span>
    </div>`;
  });
  h+=`</div>`;
  main.innerHTML=h;
  main.querySelectorAll('[data-online-genre]').forEach(card=>{
    card.onclick=()=>setView('genreOnline',card.dataset.onlineGenre);
  });
  loadGenreThumbs(genres);
}
let genreDetailToken=0;
async function renderGenreOnline(name){
  name=name||'Trending';
  const token=++genreDetailToken;
  const query=genreQuery(name);
  const local=songs.filter(s=>!s.online&&(s.genre||'Unknown').toLowerCase()===String(name).toLowerCase());
  main.innerHTML=`<div class="view-title">${esc(name)}</div>
    <div class="genre-actions">
      <button class="pill-btn" id="genreBack" style="margin:0">Back to Genres</button>
      ${local.length?`<button class="pill-btn accent" id="genreLocalPlay" style="margin:0">Play Local (${local.length})</button>`:''}
      <span style="font-size:12px;opacity:.85;font-weight:700;text-transform:uppercase;letter-spacing:.5px">JioSaavn: ${esc(query)}</span>
    </div>
    <div id="saavnResultsBox">
      <div class="empty" style="height:auto;padding:50px 0">
        <div style="font-size:50px;animation:spin 1s linear infinite;display:inline-block">⏳</div>
        <h2 style="margin-top:14px">Loading ${esc(name)} songs…</h2>
        <p style="opacity:.85;font-size:13px">Connecting to JioSaavn</p>
      </div>
    </div>`;
  document.getElementById('genreBack')?.addEventListener('click',()=>setView('genres'));
  document.getElementById('genreLocalPlay')?.addEventListener('click',()=>playByList(local.map(s=>s.id),0));
  try{
    const json=await saavnFetch('/search/songs?query='+encodeURIComponent(query)+'&limit=40');
    // The user navigated elsewhere while we fetched — a stale response must not
    // overwrite the newer view's results/queue or touch its DOM.
    if(token!==genreDetailToken||currentView!=='genreOnline')return;
    const results=saavnResultArray(json);
    const mapped=results.map(mapSaavnSong);
    saavnResults=mapped.filter(s=>s.streamUrl);
    saavnQueue=saavnResults.map(s=>s.id);
    const gbox=document.getElementById('saavnResultsBox');
    if(!gbox)return;
    if(!saavnResults.length){
      gbox.innerHTML=`<div class="empty" style="height:auto;padding:40px 0">
        <div class="big-ico">🔍</div><h2>No playable songs found</h2>
        <p>Try another genre or change the JioSaavn API URL from settings.</p></div>`;
      return;
    }
    renderSaavnResults();
  }catch(e){
    if(token!==genreDetailToken||currentView!=='genreOnline')return;
    console.error('[Genre Saavn]',e);
    const box=document.getElementById('saavnResultsBox');
    if(box)box.innerHTML=`<div class="empty" style="height:auto;padding:40px 0">
      <div class="big-ico"><svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg></div>
      <h2>Couldn't load ${esc(name)}</h2>
      <p style="max-width:440px;margin-top:6px">${esc(e.message)}</p>
      <button class="pill-btn accent" id="genreRetry">Retry</button>
    </div>`;
    document.getElementById('genreRetry')?.addEventListener('click',()=>renderGenreOnline(name));
  }
}
function renderHistory(){
  let h=`<div class="view-title">History</div>`;
  if(!history.length){h+=`<div class="empty"><div class="big-ico"><svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg></div><h2>No history yet</h2></div>`;main.innerHTML=h;return;}
  const hist=history.slice(0,100).map(restoreHistorySong).filter(Boolean);
  h+=songGridHTML(hist);
  main.innerHTML=h;attachSongRows(hist);
}
function renderFocus(){main.innerHTML=`<div class="empty"><div class="big-ico"><svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg></div><h2>Focus</h2><p>Curated focus playlists coming soon</p></div>`;}
function renderPlaylist(id){
  const p=resolvePlaylist(id);if(!p){setView('playlists');return;}
  const list=playlistSongs(p);
  const ids=list.map(s=>s.id);
  const total=list.reduce((s,x)=>s+(x.duration||0),0);
  let h=`<div class="album-detail"><img class="big-art" src="${playlistCover(p)}" alt="Playlist cover artwork">
    <div class="info"><div class="sub">${p.builtin?'Built-in Playlist':'Playlist'}</div><h2 ${p.builtin?'':'contenteditable'} onblur="${p.builtin?'':`renamePlaylist('${id}',this.textContent)`}">${esc(p.name)}</h2>
    <div class="sub">${esc(p.desc||'')}</div><div class="sub">${list.length} songs · ${fmt(total)}</div>
    <button class="pill-btn accent" onclick="playByList(${JSON.stringify(ids).replace(/"/g,'&quot;')},0)">▶ Play</button>
    <button class="pill-btn" onclick="shuffle=true;updatePlayUI&&updatePlayUI();playByList(${JSON.stringify(ids).replace(/"/g,'&quot;')},0)">⇄ Shuffle</button>
    ${p.builtin?'':`<button class="pill-btn" onclick="openAddToPlaylistModal('${id}')">＋ Add Music</button>`}</div></div>`;
  if(!list.length){h+=`<div class="empty"><div class="big-ico"><svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg></div><h2>This playlist is empty</h2><p>${p.builtin?'Like songs to add them here.':'Drag songs here or use Add Music.'}</p></div>`;}
  else{h+=songGridHTML(list);}
  main.innerHTML=h;attachSongRows(list);highlightPlaying();
}
function renderSearch(q){
  const query=(q||'').trim();
  const term=query.toLowerCase();
  if(!term){const recent=LS.get('music_player_recent_searches',[]);
    main.innerHTML=`<div class="view-title">Search</div><div style="opacity:.78">Recent: ${recent.map(r=>`<span style="cursor:pointer;margin-right:10px" onclick="document.getElementById('searchInput').value=${jsStr(r)};doSearch(${jsStr(r)})">${esc(r)}</span>`).join('')||'None'}</div>`;return;}
  // Search is online-only (JioSaavn). Local/imported songs live in the Local
  // Files tab and are intentionally not mixed into search results.
  let h=`<div class="view-title">Search: "${esc(query)}"</div>`;
  h+=`<div id="saavnResultsBox"></div>`;
  main.innerHTML=h;highlightPlaying();
  loadUniversalOnlineResults(query);
}
function renderStats(){
  const totalPlays=Object.values(playCounts).reduce((a,b)=>a+b,0);
  const totalTime=songs.reduce((s,x)=>s+(x.duration||0)*(playCounts[x.id]||0),0);
  const topSongs=Object.keys(playCounts).sort((a,b)=>playCounts[b]-playCounts[a]).slice(0,10);
  let h=`<div class="view-title">Statistics</div>
    <div style="display:flex;gap:20px;margin-bottom:24px">
    <div class="glass" style="padding:18px;border-radius:14px;flex:1"><div style="font-size:32px;font-weight:800">${totalPlays}</div><div style="opacity:.78">Total Plays</div></div>
    <div class="glass" style="padding:18px;border-radius:14px;flex:1"><div style="font-size:32px;font-weight:800">${Math.round(totalTime/60)}m</div><div style="opacity:.78">Listening Time</div></div>
    <div class="glass" style="padding:18px;border-radius:14px;flex:1"><div style="font-size:32px;font-weight:800">${songs.length}</div><div style="opacity:.78">Songs</div></div></div>
    <h3 style="margin-bottom:12px">Most Played</h3>`;
  const topList=topSongs.map(id=>getSongById(id)).filter(Boolean);
  h+=songGridHTML(topList);
  main.innerHTML=h;attachSongRows(topList);
}

//=================== JIOSAAVN (ONLINE) ===================
// Primary: https://jiosaavn-api-ten-beryl.vercel.app (confirmed working)
// The API base list is stored in localStorage so a working endpoint is remembered.
// Reset to default: clear 'saavn_bases' from localStorage.
let SAAVN_BASES=LS.get('saavn_bases',null)||[
  'https://jiosaavn-api-ten-beryl.vercel.app/api'
];
// Wavely backend (Vercel serverless cache-proxy). Client hits these first for
// speed; on any failure it falls back to the direct third-party APIs below, so
// the app keeps working even if the backend is down. Override base for desktop.
const WAVELY_API=(typeof window!=='undefined'&&window.WAVELY_API_BASE)||'/api';
let USE_BACKEND=LS.get('use_backend',true);
let saavnResults=[];
let saavnQueue=[];
const saavnSongCache={};
const saavnCacheKeys=[];
const SAAVN_CACHE_MAX=2000;
let saavnSearchTimer=null;
let saavnLastQuery='';
let saavnSearchToken=0;
let universalSearchToken=0;
const LYRICS_FETCH_TIMEOUT_MS=8000;

function fetchWithTimeout(url,ms,signal){
  const ctrl=new AbortController();
  const tid=setTimeout(()=>ctrl.abort(),ms);
  if(signal){
    if(signal.aborted)ctrl.abort();
    else signal.addEventListener('abort',()=>ctrl.abort(),{once:true});
  }
  return fetch(url,{headers:{'Accept':'application/json'},signal:ctrl.signal})
    .finally(()=>clearTimeout(tid));
}
// Resolve `p`, but give up after `ms` and return `fallback` — used so slow lyrics/
// cover lookups can't hold up a download once the audio is ready.
function raceTimeout(p,ms,fallback){
  return Promise.race([Promise.resolve(p).catch(()=>fallback),new Promise(r=>setTimeout(()=>r(fallback),ms))]);
}
function firstTruthy(promises){
  return new Promise(resolve=>{
    let pending=promises.length;
    if(!pending){resolve(null);return;}
    let done=false;
    promises.forEach(p=>{
      Promise.resolve(p).then(v=>{
        if(done)return;
        if(v){done=true;resolve(v);return;}
        if(--pending===0)resolve(null);
      }).catch(()=>{
        if(!done&&--pending===0)resolve(null);
      });
    });
  });
}

// Short session cache for API responses: repeat visits to the same artist/genre/
// search within the TTL reuse the result instead of re-hitting the network. The
// shared promise also dedupes concurrent identical requests. Suggestion endpoints
// are excluded so radio/infinite-play keeps its variety.
const saavnFetchMemo=new Map(); // path -> {t, p}
const SAAVN_MEMO_TTL=5*60*1000;
function saavnFetch(path){
  if(path.includes('/suggestions'))return saavnFetchUncached(path);
  const hit=saavnFetchMemo.get(path);
  if(hit&&Date.now()-hit.t<SAAVN_MEMO_TTL)return hit.p;
  const p=saavnFetchUncached(path);
  saavnFetchMemo.set(path,{t:Date.now(),p});
  p.catch(()=>saavnFetchMemo.delete(path)); // never cache failures
  if(saavnFetchMemo.size>100)saavnFetchMemo.delete(saavnFetchMemo.keys().next().value);
  return p;
}
async function saavnFetchUncached(path){
  let lastErr;
  // Try the cached Wavely backend first (fast, edge-cached). Fall back to direct.
  if(USE_BACKEND){
    try{
      const res=await fetchWithTimeout(WAVELY_API+'/saavn?path='+encodeURIComponent(path),10000);
      if(res.ok){
        const json=await res.json();
        if(json&&json.success!==false&&!json.error)return json;
      }
    }catch(e){/* backend unavailable — fall through to direct APIs */}
  }
  for(let i=0;i<SAAVN_BASES.length;i++){
    const base=SAAVN_BASES[i].replace(/\/+$/,'');
    const url=base+path;
    try{
      const res=await fetchWithTimeout(url,10000);
      if(!res.ok){lastErr=new Error('HTTP '+res.status+' — '+base);continue;}
      const json=await res.json();
      if(json&&json.success===false){lastErr=new Error('API error from '+base);continue;}
      if(i!==0){SAAVN_BASES=[base,...SAAVN_BASES.filter((_,j)=>j!==i)];LS.set('saavn_bases',SAAVN_BASES);}
      return json;
    }catch(e){
      lastErr=new Error((e.name==='AbortError'?'Timeout (10s)':'Network error')+' — '+base);
      console.warn('[Saavn]',url,e.message);
    }
  }
  throw lastErr||new Error('All Saavn endpoints failed');
}

function pickBest(arr){
  if(typeof arr==='string'&&arr)return arr;
  if(!Array.isArray(arr)||!arr.length)return '';
  for(let i=arr.length-1;i>=0;i--){
    const u=(arr[i]||{}).url||(arr[i]||{}).link;
    if(u)return u;
  }
  return '';
}

function saavnArtists(raw){
  try{
    // Shape 1 (search/songs): artists.primary[].name
    if(raw.artists?.primary?.length) return raw.artists.primary.map(a=>a.name).join(', ');
    // Shape 2 (search, no downloadUrl): primaryArtists string
    if(typeof raw.primaryArtists==='string'&&raw.primaryArtists) return raw.primaryArtists;
    // Shape 3: flat artists array
    if(Array.isArray(raw.artists)&&raw.artists[0]?.name) return raw.artists.map(a=>a.name).join(', ');
    // Shape 4: singers string
    if(typeof raw.singers==='string'&&raw.singers) return raw.singers;
  }catch(e){}
  return 'Unknown Artist';
}

function cleanHtml(s){
  return String(s||'').replace(/&quot;/g,'"').replace(/&amp;/g,'&').replace(/&#039;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>').trim();
}

function mapSaavnSong(raw){
  const id='saavn_'+raw.id;
  const cached=saavnSongCache[id];
  // Some response shapes omit downloadUrl; if the song was first cached from one
  // of those (no streamUrl) and this response has it, rebuild instead of keeping
  // the unplayable entry for the whole session.
  if(cached&&(cached.streamUrl||!pickBest(raw.downloadUrl)))return cached;
  // Prefer 500x500 image then 150x150
  const art=pickBest(raw.image)||genArt(hashCode(raw.id||''),cleanHtml(raw.name||raw.title||'??').slice(0,2).toUpperCase());
  const streamUrl=pickBest(raw.downloadUrl);
  const albumName=raw.album?.name||(typeof raw.album==='string'?raw.album:'')||'JioSaavn';
  const song={
    id,saavnId:raw.id,
    title:cleanHtml(raw.name||raw.title||'Unknown'),
    artist:saavnArtists(raw),
    album:cleanHtml(albumName),
    genre:raw.language?String(raw.language).replace(/^\w/,c=>c.toUpperCase()):'Online',
    year:String(raw.year||''),
    duration:+(raw.duration||0),
    art,streamUrl,downloadUrl:raw.downloadUrl||[],
    online:true,format:'STREAM',
    popularity:+(raw.playCount||raw.play_count||0),
    language:String(raw.language||'').toLowerCase(),
    hasLyrics:!!raw.hasLyrics,
    lyricsId:raw.lyricsId||null
  };
  saavnSongCache[id]=song;
  // Cap the cache so it cannot grow unbounded across sessions. On a rebuild the
  // key is already tracked — don't double-add it to the LRU list.
  if(!cached)saavnCacheKeys.push(id);
  if(saavnCacheKeys.length>SAAVN_CACHE_MAX){
    const old=saavnCacheKeys.shift();
    if(old)delete saavnSongCache[old];
  }
  return song;
}

//=================== SEARCH RANKING & RECOMMENDATION QUALITY ===================
// JioSaavn returns results in its own order, which buries the original track
// under lofi/remix/slowed+reverb spam and near-duplicate album re-releases.
// These helpers re-rank by relevance to the query and de-duplicate, and clean up
// the infinite-play recommendations (dedupe vs history, artist diversity).

// "Junk" version markers. We only penalize these when the QUERY didn't ask for
// them — so searching "song lofi" still surfaces lofi versions.
const SAAVN_JUNK_RE=/\b(remix|lo-?fi|slowed|reverb|sped\s*up|nightcore|8d|karaoke|instrumental|cover|mashup|revisit|reprise|acoustic version)\b/i;

function saavnNorm(s){
  return String(s||'').toLowerCase()
    .replace(/\(.*?\)|\[.*?\]/g,' ')       // drop (feat…)/[remix] parentheticals
    .replace(/[^\p{L}\p{N}]+/gu,' ')       // keep letters/digits of ANY script (Hindi etc.)
    .replace(/\s+/g,' ').trim();
}
function saavnTokens(s){return new Set(saavnNorm(s).split(' ').filter(w=>w.length>1));}
function saavnKey(song){return saavnNorm(song.title)+'|'+saavnNorm(String(song.artist||'').split(',')[0]);}

// Score a single result against the query. Higher = more relevant.
function scoreSaavnMatch(song,qNorm,qTokens,queryWantsJunk){
  const title=saavnNorm(song.title), artist=saavnNorm(song.artist);
  let score=0;
  if(title===qNorm)score+=100;                       // exact title
  else if(title.startsWith(qNorm))score+=60;         // prefix
  else if(title.includes(qNorm))score+=35;           // substring
  // Token overlap (query tokens found in title, then artist)
  const tTok=saavnTokens(song.title), aTok=saavnTokens(song.artist);
  let inTitle=0,inArtist=0;
  qTokens.forEach(w=>{if(tTok.has(w))inTitle++;else if(aTok.has(w))inArtist++;});
  if(qTokens.size){
    score+=40*(inTitle/qTokens.size);                // most query words matched the title
    score+=18*(inArtist/qTokens.size);               // some matched the artist (artist query)
  }
  // Popularity as a gentle tiebreaker (log-scaled so a hit can't be outweighed)
  if(song.popularity>0)score+=Math.min(12,Math.log10(song.popularity+1)*3);
  if(song.hasLyrics)score+=1.5;
  // Penalize junk versions unless the user explicitly asked for them
  if(!queryWantsJunk&&SAAVN_JUNK_RE.test(song.title+' '+song.album))score-=45;
  // Penalize absurdly short/long (interludes, 1hr mixes) as likely non-matches
  if(song.duration&&(song.duration<45||song.duration>900))score-=8;
  return score;
}

// Re-rank + de-duplicate a list of mapped Saavn songs for a query.
function rankSaavnResults(songs,query){
  const qNorm=saavnNorm(query), qTokens=saavnTokens(query);
  const queryWantsJunk=SAAVN_JUNK_RE.test(query);
  const scored=songs.map(s=>({s,score:scoreSaavnMatch(s,qNorm,qTokens,queryWantsJunk)}));
  scored.sort((a,b)=>b.score-a.score);
  // Dedupe near-identical (same title+primary-artist), keeping the top-scored.
  const seen=new Set(),out=[];
  for(const {s} of scored){
    const k=saavnKey(s);
    if(seen.has(k))continue;
    seen.add(k);out.push(s);
  }
  return out;
}

// Clean a set of recommendation candidates: drop dupes, already-queued, recently
// played, and junk versions; cap consecutive songs by the same artist for variety.
function refineRecommendations(cands,{seedArtist='',maxPerArtist=2}={}){
  const inQueue=new Set(queue);
  const recentKeys=new Set((history||[]).slice(0,40).map(h=>h.song?saavnKey(h.song):'').filter(Boolean));
  const seen=new Set(),artistCount={},out=[];
  for(const s of cands){
    if(!s||!s.streamUrl)continue;
    if(inQueue.has(s.id))continue;
    const k=saavnKey(s);
    if(seen.has(k)||recentKeys.has(k))continue;
    if(SAAVN_JUNK_RE.test(s.title))continue;
    const a=saavnNorm(String(s.artist||'').split(',')[0]);
    if((artistCount[a]||0)>=maxPerArtist)continue;   // diversity: cap per artist
    seen.add(k);artistCount[a]=(artistCount[a]||0)+1;out.push(s);
  }
  return out;
}

async function doSaavnSearch(q){
  q=(q||'').trim();
  const token=++saavnSearchToken;
  const box=document.getElementById('saavnResultsBox');
  if(!q){if(box)box.innerHTML='';return;}
  if(box)box.innerHTML=`<div class="results-head"><span class="results-title">Searching…</span><span class="results-hint">JioSaavn</span></div>`+skeletonGrid(12);
  try{
    const json=await saavnFetch('/search/songs?query='+encodeURIComponent(q)+'&limit=40');
    // A newer search started while we were awaiting — discard stale results.
    if(token!==saavnSearchToken)return;
    const box2=document.getElementById('saavnResultsBox');
    // Normalise across response shapes
    let results=[];
    if(Array.isArray(json?.data?.results))       results=json.data.results;
    else if(Array.isArray(json?.results))         results=json.results;
    else if(Array.isArray(json?.data?.songs?.results)) results=json.data.songs.results;
    else if(Array.isArray(json))                  results=json;

    const mapped=results.map(mapSaavnSong);
    // Re-rank by relevance + de-duplicate (raw API order buries the original).
    saavnResults=rankSaavnResults(mapped.filter(s=>s.streamUrl),q);
    if(!saavnResults.length){
      box2.innerHTML=`<div class="empty" style="height:auto;padding:40px 0"><div class="big-ico">🔍</div><h2>No results for "${esc(q)}"</h2></div>`;
      return;
    }
    saavnQueue=saavnResults.map(s=>s.id);
    saveRecentSaavn(q);
    renderSaavnResults();
  }catch(e){
    console.error('[Saavn search]',e);
    if(token!==saavnSearchToken)return;
    const box2=document.getElementById('saavnResultsBox');
    if(!box2)return;
    box2.innerHTML=`
      <div class="empty" style="height:auto;padding:40px 0">
        <div class="big-ico"><svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg></div>
        <h2>Couldn't reach JioSaavn</h2>
        <p style="max-width:440px;margin-top:6px">${esc(e.message)}</p>
        <p style="opacity:.85;font-size:12px;max-width:440px;margin-top:4px">
          Open DevTools (F12 → Console) to see full error details.</p>
        <div style="display:flex;gap:10px;margin-top:14px;flex-wrap:wrap;justify-content:center">
          <button class="pill-btn accent" id="saavnRetry">🔄 Retry</button>
          <button class="pill-btn" id="saavnSetApi">⚙ Change API URL</button>
        </div>
      </div>`;
    document.getElementById('saavnRetry')?.addEventListener('click',()=>doSaavnSearch(q));
    document.getElementById('saavnSetApi')?.addEventListener('click',()=>setSaavnApi(q));
  }
}

function setSaavnApi(pendingQuery){
  const current=SAAVN_BASES[0]||'https://jiosaavn-api-ten-beryl.vercel.app/api';
  const url=prompt(
    'Enter your JioSaavn API base URL.\n\n'+
    'Format: https://your-deployment.vercel.app/api\n'+
    'Default: https://jiosaavn-api-ten-beryl.vercel.app/api',
    current
  );
  if(!url)return;
  const clean=url.trim().replace(/\/+$/,'');
  SAAVN_BASES=[clean,...SAAVN_BASES.filter(b=>b!==clean)];
  LS.set('saavn_bases',SAAVN_BASES);
  toast('✓ API URL updated — retrying search…');
  if(pendingQuery)doSaavnSearch(pendingQuery);
}

function renderSaavnResults(){
  const box=document.getElementById('saavnResultsBox');if(!box)return;
  const count=saavnResults.length;
  let h=`<div class="results-head">
    <span class="results-title">Results</span>
    <span class="results-pill">${count} song${count!==1?'s':''}</span>
    <span class="results-hint">tap a cover to play</span></div>`;
  h+=songGridHTML(saavnResults,'data-saavn="1"',{badge:true});
  box.innerHTML=h;
  // Single click anywhere on a card (the cover) plays that song and starts its
  // personalized suggestions; right-click opens the song menu.
  const bind=nodes=>{
    (nodes||[...box.querySelectorAll('.song-row')]).forEach(row=>{
      const id=row.dataset.id;
      row.onclick=()=>playSaavnList(id);
      row.oncontextmenu=e=>{e.preventDefault();showSongContext(e,id);};
      row.ondragstart=e=>{e.dataTransfer.setData('songId',id);};
    });
  };
  _gridChunkDone=bind;   // keep later chunks wired up as they land
  bind();
  highlightPlaying();
}

async function loadUniversalOnlineResults(query){
  const token=++universalSearchToken;
  const box=document.getElementById('saavnResultsBox');
  if(!box)return;
  box.innerHTML=`<div class="results-head"><span class="results-title">Searching…</span><span class="results-hint">JioSaavn</span></div>`+skeletonGrid(12);
  try{
    const json=await saavnFetch('/search/songs?query='+encodeURIComponent(query)+'&limit=30');
    if(token!==universalSearchToken)return;
    let results=[];
    if(Array.isArray(json?.data?.results))       results=json.data.results;
    else if(Array.isArray(json?.results))         results=json.results;
    else if(Array.isArray(json?.data?.songs?.results)) results=json.data.songs.results;
    else if(Array.isArray(json))                  results=json;
    const mapped=results.map(mapSaavnSong);
    saavnResults=rankSaavnResults(mapped.filter(s=>s.streamUrl),query);
    saavnQueue=saavnResults.map(s=>s.id);
    if(!saavnResults.length){
      box.innerHTML=`<div style="opacity:.85;font-size:13px;padding:8px 0 18px">No online results</div>`;
      return;
    }
    renderSaavnResults();
  }catch(e){
    if(token!==universalSearchToken)return;
    console.warn('[Universal search]',e);
    box.innerHTML=`<div style="opacity:.85;font-size:13px;padding:8px 0 18px">Online search unavailable</div>`;
  }
}

function playSaavnList(startId){
  // From search results we start a "radio": play just this song, and let
  // infinite playback fill the queue with RELATED songs (not the search list).
  playRadio(startId);
}
async function lyricsForDownload(song){
  let lyr=lyricsStore[song.id]||'';
  if(!lyr&&song.title){
    try{lyr=await fetchLyricsOnline(song)||'';}catch(e){}
  }
  if(!lyr)return '';
  // Embed line-synced LRC ([mm:ss.xx] line) — widely supported by players.
  // Word-level <…> stamps are dropped (cleanLyricText also strips them).
  try{
    const lines=parseLRC(lyr);
    if(lines.some(l=>l.t!=null)){
      const ts=s=>{const m=Math.floor(s/60),sec=(s-m*60).toFixed(2).padStart(5,'0');return String(m).padStart(2,'0')+':'+sec;};
      let out='';
      for(const l of lines){
        const lineTxt=(l.text||'').trim();
        if(l.t!=null&&lineTxt)out+='['+ts(l.t)+']'+lineTxt+'\n';
        else if(lineTxt)out+=lineTxt+'\n';
      }
      if(out)return out.trim();
    }
  }catch(e){}
  return cleanLyricText(lyr);
}
// [ms,text] pairs for the SYLT frame — word-level when the stored LRC has
// word timestamps, line-level otherwise.
function syltPairsForDownload(song){
  try{
    const raw=lyricsStore[song.id];
    if(!raw)return null;
    const lines=parseLRC(raw);
    const pairs=[];
    for(const l of lines){
      if(l.words&&l.words.length&&l.words.some(w=>w.t!=null)){
        for(const w of l.words)if(w.t!=null)pairs.push([Math.round(w.t*1000),w.text+' ']);
      }else if(l.t!=null&&(l.text||'').trim()){
        pairs.push([Math.round(l.t*1000),l.text.trim()+'\n']);
      }
    }
    return pairs.length?pairs:null;
  }catch(e){return null;}
}
function textBytes(s){return new TextEncoder().encode(String(s||''));}
function strBytes(s){return Uint8Array.from(String(s||''),c=>c.charCodeAt(0)&255);}
function u32be(n){const b=new Uint8Array(4);new DataView(b.buffer).setUint32(0,n>>>0,false);return b;}
function u32le(n){const b=new Uint8Array(4);new DataView(b.buffer).setUint32(0,n>>>0,true);return b;}
function concatBytes(parts){
  const total=parts.reduce((n,p)=>n+p.length,0), out=new Uint8Array(total);
  let off=0;parts.forEach(p=>{out.set(p,off);off+=p.length;});
  return out;
}
function id3Size(n){return Uint8Array.from([(n>>21)&127,(n>>14)&127,(n>>7)&127,n&127]);}
function id3TextFrame(id,text){
  const payload=concatBytes([Uint8Array.of(3),textBytes(text)]);
  return concatBytes([strBytes(id),u32be(payload.length),Uint8Array.of(0,0),payload]);
}
function id3UsltFrame(lyrics){
  const payload=concatBytes([Uint8Array.of(3),strBytes('eng'),Uint8Array.of(0),textBytes(lyrics)]);
  return concatBytes([strBytes('USLT'),u32be(payload.length),Uint8Array.of(0,0),payload]);
}
// SYLT frame — synchronized lyrics with per-word millisecond timestamps
// (ID3v2.3: UTF-8, eng, timestamp format 2 = milliseconds, content type 1 = lyrics).
function id3SyltFrame(pairs){
  const parts=[Uint8Array.of(3),strBytes('eng'),Uint8Array.of(2,1),Uint8Array.of(0)];
  for(const [ms,txt] of pairs){
    parts.push(textBytes(txt),Uint8Array.of(0),u32be(ms));
  }
  const payload=concatBytes(parts);
  return concatBytes([strBytes('SYLT'),u32be(payload.length),Uint8Array.of(0,0),payload]);
}
// APIC frame — embedded cover art (ID3v2.3). Picture type 0x03 = front cover.
function id3ApicFrame(imgBytes,mime){
  const payload=concatBytes([
    Uint8Array.of(0),                         // text encoding: ISO-8859-1
    strBytes(mime||'image/jpeg'),Uint8Array.of(0), // MIME type + null terminator
    Uint8Array.of(3),                         // picture type: front cover
    Uint8Array.of(0),                         // description (empty) + null
    imgBytes
  ]);
  return concatBytes([strBytes('APIC'),u32be(payload.length),Uint8Array.of(0,0),payload]);
}
function embedLyricsInMp3(bytes,song,lyrics,cover,sylt){
  let start=0;
  if(bytes[0]===0x49&&bytes[1]===0x44&&bytes[2]===0x33&&bytes.length>10){
    const size=(bytes[6]<<21)|(bytes[7]<<14)|(bytes[8]<<7)|bytes[9];
    start=10+size;
    if(bytes[5]&0x10)start+=10;
  }
  const frames=[
    id3TextFrame('TIT2',song.title||''),
    id3TextFrame('TPE1',song.artist||'')
  ];
  if(song.album)frames.push(id3TextFrame('TALB',song.album));
  if(lyrics)frames.push(id3UsltFrame(lyrics));
  if(sylt&&sylt.length)frames.push(id3SyltFrame(sylt)); // word/line timestamps
  if(cover&&cover.bytes)frames.push(id3ApicFrame(cover.bytes,cover.mime)); // embed cover art
  const body=concatBytes(frames);
  const header=concatBytes([strBytes('ID3'),Uint8Array.of(3,0,0),id3Size(body.length)]);
  return new Blob([header,body,bytes.slice(start)],{type:'audio/mpeg'});
}
function wavInfoChunk(id,value){
  let data=textBytes(value);
  if(data.length%2)data=concatBytes([data,Uint8Array.of(0)]);
  return concatBytes([strBytes(id),u32le(data.length),data]);
}
function embedLyricsInWav(bytes,song,lyrics){
  if(String.fromCharCode(...bytes.slice(0,4))!=='RIFF'||String.fromCharCode(...bytes.slice(8,12))!=='WAVE')return null;
  const chunks=[
    wavInfoChunk('INAM',song.title||''),
    wavInfoChunk('IART',song.artist||''),
    wavInfoChunk('ILYR',lyrics)
  ];
  const infoBody=concatBytes([strBytes('INFO'),...chunks]);
  const list=concatBytes([strBytes('LIST'),u32le(infoBody.length),infoBody]);
  const out=concatBytes([bytes,list]);
  new DataView(out.buffer).setUint32(4,out.length-8,true);
  return new Blob([out],{type:'audio/wav'});
}
function readAtomSize(bytes,off){
  if(off+8>bytes.length)return null;
  let size=new DataView(bytes.buffer,bytes.byteOffset+off,4).getUint32(0,false);
  const type=String.fromCharCode(...bytes.slice(off+4,off+8));
  let header=8;
  if(size===1){
    if(off+16>bytes.length)return null;
    const hi=new DataView(bytes.buffer,bytes.byteOffset+off+8,4).getUint32(0,false);
    const lo=new DataView(bytes.buffer,bytes.byteOffset+off+12,4).getUint32(0,false);
    if(hi!==0)return null;
    size=lo;header=16;
  }else if(size===0)size=bytes.length-off;
  if(size<header||off+size>bytes.length)return null;
  return {size,type,header};
}
function makeMp4Atom(type,payload){return concatBytes([u32be(payload.length+8),strBytes(type),payload]);}
function makeMp4DataAtom(text){
  const payload=concatBytes([u32be(1),u32be(0),textBytes(text)]);
  return makeMp4Atom('data',payload);
}
// covr atom holding a data atom with the image (type flag 13=JPEG, 14=PNG).
function makeMp4CovrAtom(imgBytes,isPng){
  const payload=concatBytes([u32be(isPng?14:13),u32be(0),imgBytes]);
  return makeMp4Atom('covr',makeMp4Atom('data',payload));
}
function patchMp4Container(atom,type,path,payloadAtom){
  const self=readAtomSize(atom,0);
  let contentStart=self?self.header:8;
  if(type==='meta')contentStart+=4;
  let pos=contentStart;
  while(pos<atom.length){
    const child=readAtomSize(atom,pos);
    if(!child)break;
    if(child.type===path[0]){
      const patched=path.length===1
        ? patchMp4Container(atom.slice(pos,pos+child.size),child.type,[],payloadAtom)
        : patchMp4Container(atom.slice(pos,pos+child.size),child.type,path.slice(1),payloadAtom);
      const out=concatBytes([atom.slice(0,pos),patched,atom.slice(pos+child.size)]);
      new DataView(out.buffer).setUint32(0,out.length,false);
      return out;
    }
    pos+=child.size;
  }
  if(path.length===0){
    const out=concatBytes([atom.slice(0,atom.length),payloadAtom]);
    new DataView(out.buffer).setUint32(0,out.length,false);
    return out;
  }
  return null;
}
function embedLyricsInM4a(bytes,song,lyrics,cover){
  let off=0, moov=null, mdat=null;
  while(off<bytes.length){
    const atom=readAtomSize(bytes,off);if(!atom)break;
    if(atom.type==='moov')moov={off,size:atom.size};
    if(atom.type==='mdat')mdat={off,size:atom.size};
    off+=atom.size;
  }
  // Avoid moving media data; only patch files where moov is already after mdat.
  if(!moov||!mdat||moov.off<mdat.off)return null;
  // Insert a ©lyr (lyrics) and/or covr (cover art) atom into moov/udta/meta/ilst.
  const items=[];
  if(lyrics)items.push(makeMp4Atom('©lyr',makeMp4DataAtom(lyrics)));
  if(cover&&cover.bytes)items.push(makeMp4CovrAtom(cover.bytes,cover.isPng));
  if(!items.length)return null;
  let patchedMoov=bytes.slice(moov.off,moov.off+moov.size);
  for(const item of items){
    const p=patchMp4Container(patchedMoov,'moov',['udta','meta','ilst'],item);
    if(!p)return null;
    patchedMoov=p;
  }
  return new Blob([bytes.slice(0,moov.off),patchedMoov,bytes.slice(moov.off+moov.size)],{type:'audio/mp4'});
}
function audioExtFromBytes(bytes,url='',fallback='m4a'){
  const urlExt=(url.split('?')[0].match(/\.([a-z0-9]+)$/i)||[])[1]?.toLowerCase();
  if(['mp3','m4a','mp4','aac','wav','flac','ogg','oga','opus'].includes(urlExt))return urlExt==='mp4'?'m4a':urlExt;
  const head=String.fromCharCode(...bytes.slice(0,12));
  if(bytes[0]===0x49&&bytes[1]===0x44&&bytes[2]===0x33)return 'mp3';
  if(bytes[0]===0xff&&(bytes[1]&0xe0)===0xe0)return 'mp3';
  if(head.startsWith('RIFF')&&head.slice(8,12)==='WAVE')return 'wav';
  if(head.startsWith('fLaC'))return 'flac';
  if(head.startsWith('OggS'))return 'ogg';
  if(head.slice(4,8)==='ftyp')return 'm4a';
  return fallback;
}
// Fetch the song's cover as raw bytes (JPEG/PNG only) for tag embedding. Prefers a
// real image; if the art is a generated SVG placeholder, tries iTunes instead.
async function fetchCoverForDownload(song){
  try{
    let src=song.art||'';
    if(!src||/^data:image\/svg/i.test(src)){
      src=await fetchItunesSongArt(song.title,song.artist,600).catch(()=>'')||'';
    }
    if(!src)return null;
    // Route remote images through the backend cover proxy to dodge CORS (so the
    // bytes are readable for tag embedding) and to hit the edge cache.
    const fetchUrl=(USE_BACKEND&&/^https?:\/\//i.test(src))?WAVELY_API+'/cover?url='+encodeURIComponent(src):src;
    const res=await fetchWithTimeout(fetchUrl,30000);
    if(!res.ok)return null;
    const bytes=new Uint8Array(await (await res.blob()).arrayBuffer());
    const isPng=bytes[0]===0x89&&bytes[1]===0x50;
    const isJpg=bytes[0]===0xFF&&bytes[1]===0xD8;
    if(!isPng&&!isJpg)return null; // only JPEG/PNG are embeddable
    return {bytes,mime:isPng?'image/png':'image/jpeg',isPng};
  }catch(e){return null;}
}
async function embedLyricsInAudioBlob(blob,song,lyrics,cover,url='',sylt=null){
  if(!lyrics&&!(cover&&cover.bytes))return {blob,embedded:false,reason:'nothing to embed'};
  const bytes=new Uint8Array(await blob.arrayBuffer());
  const head=String.fromCharCode(...bytes.slice(0,12));
  const ext=(url.split('?')[0].match(/\.([a-z0-9]+)$/i)||[])[1]?.toLowerCase()||'';
  let out=null;
  if(bytes[0]===0x49&&bytes[1]===0x44&&bytes[2]===0x33||ext==='mp3')out=embedLyricsInMp3(bytes,song,lyrics,cover,sylt);
  else if(head.startsWith('RIFF')&&head.slice(8,12)==='WAVE')out=embedLyricsInWav(bytes,song,lyrics); // WAV: lyrics only
  else if(head.slice(4,8)==='ftyp'||['m4a','mp4','aac'].includes(ext))out=embedLyricsInM4a(bytes,song,lyrics,cover);
  return out?{blob:out,embedded:true,hasCover:!!(cover&&cover.bytes),hasLyrics:!!lyrics}:{blob,embedded:false,reason:'unsupported format'};
}
// Start a radio from a single song: queue = [song], then related suggestions are
// auto-appended by infinite playback (maybeExtendQueue) as it plays.
async function downloadSaavnSong(songId){
  const song=songs.find(s=>s.id===songId)||saavnSongCache[songId];
  if(!song||!song.streamUrl){toast('No download URL');return;}
  try{
    // Use the 320kbps URL if available, else highest available
    let url=song.streamUrl;
    const qual=Array.isArray(song.downloadUrl)?song.downloadUrl.find(q=>q&&q.quality==='320kbps'):null;
    if(qual&&qual.url)url=qual.url;
  const safeName=`${song.artist} - ${song.title}`.replace(/[\\\/:*?"<>|]/g,'_').slice(0,120);
  if(typeof navigator!=='undefined'&&navigator.onLine===false){toast('You appear to be offline');return;}
  toast(`⬇ Downloading ${safeName}…`);
  // Lyrics + cover lookups run concurrently with the audio download.
  const lyricsPromise=lyricsForDownload(song).catch(()=>'');
  const coverPromise=fetchCoverForDownload(song).catch(()=>null);
  const res=await fetchWithTimeout(url,60000);
  if(!res.ok)throw new Error('HTTP '+res.status);
    const blob=await res.blob();
    const dlExt=audioExtFromBytes(new Uint8Array(await blob.slice(0,16).arrayBuffer()),url,'m4a');
    let lyrics='', embedded={blob,embedded:false}, finalBlob=blob;
    try{
      // Don't let slow lyrics/cover lookups delay the save — cap the wait once the
      // audio is in hand (they were fetching concurrently, so usually already done).
      lyrics=await raceTimeout(lyricsPromise,2000,'');
      const cover=await raceTimeout(coverPromise,2000,null);
      embedded=await embedLyricsInAudioBlob(blob,song,lyrics,cover,url,syltPairsForDownload(song));
      finalBlob=embedded.blob;
    }catch(e){console.warn('[Tag embed]',e);}
    const a=document.createElement('a');
    const objUrl=URL.createObjectURL(finalBlob);
    a.href=objUrl;
    a.download=safeName+'.'+dlExt;
    document.body.appendChild(a);a.click();a.remove();
    // Revoke on a later tick so the browser can finish fetching the blob for download.
    setTimeout(()=>URL.revokeObjectURL(objUrl),4000);
    if(embedded.embedded){
      const bits=[embedded.hasLyrics&&'lyrics',embedded.hasCover&&'cover'].filter(Boolean).join(' + ');
      toast(`✓ Downloaded${bits?' with '+bits:''}: ${safeName}`);return;
    }
    toast(`✓ Downloaded: ${safeName}`);
  }catch(e){
    console.error('[Download]',e);
    toast('⚠ Download failed — '+e.message);
  }
}

function playRadio(songId){
  queue=[songId];
  currentIndex=0;
  playSong(songId);
  if(infinitePlay)toast('✨ Playing — personalized suggestions will follow');
}

function saveRecentSaavn(q){
  const rs=LS.get('saavn_recent',[]);
  if(q&&!rs.includes(q)){rs.unshift(q);LS.set('saavn_recent',rs.slice(0,8));}
}

//============================ EXPLORE (JioSaavn suggestions) ============================
const explorePlaylistCache={};   // playlist id -> {meta, songs:[mappedSong]}
let exploreData=null;            // cached fetched sections

// Curated discovery queries — each becomes a horizontal row of playlists.
const EXPLORE_SECTIONS=[
  {key:'trending', title:'🔥 Trending Now',       query:'trending'},
  {key:'top',      title:'⭐ Top Charts',          query:'top hits 2026'},
  {key:'romance',  title:'💖 Love & Romance',      query:'romantic hits'},
  {key:'party',    title:'🎉 Party & Dance',       query:'party dance'},
  {key:'chill',    title:'🌙 Chill & Lofi',        query:'lofi chill'},
  {key:'punjabi',  title:'🎤 Punjabi Beats',       query:'punjabi hits'},
  {key:'english',  title:'🌍 English Pop',         query:'english pop hits'}
];

function mapSaavnPlaylistCard(p){
  return {
    id:p.id,
    name:cleanHtml(p.name||p.title||'Playlist'),
    art:pickBest(p.image)||genArt(hashCode(p.id||''),'PL'),
    songCount:p.songCount||p.song_count||0,
    language:p.language||'',
    url:p.url||''
  };
}

async function fetchExplorePlaylists(query){
  const json=await saavnFetch('/search/playlists?query='+encodeURIComponent(query)+'&limit=12');
  let results=[];
  if(Array.isArray(json?.data?.results)) results=json.data.results;
  else if(Array.isArray(json?.results))  results=json.results;
  else if(Array.isArray(json?.data))     results=json.data;
  return results.map(mapSaavnPlaylistCard).filter(p=>p.id);
}

function renderExplore(){
  let h=`
    <div class="view-title" style="display:flex;align-items:center;gap:12px">
      <span style="font-size:28px">🧭</span> Explore
      <span style="font-size:13px;font-weight:400;opacity:.85;margin-left:4px">Curated playlists from JioSaavn</span>
      <button class="pill-btn" id="exploreRefresh" style="margin-left:auto;font-size:12px;padding:6px 14px">🔄 Refresh</button>
    </div>
    <div id="exploreBody"></div>`;
  main.innerHTML=h;
  document.getElementById('exploreRefresh').onclick=()=>{exploreData=null;loadExplore(true);};
  loadExplore(false);
}

async function loadExplore(force){
  const body=document.getElementById('exploreBody');
  if(!body)return;
  // Use cached data if available (instant re-render on tab revisit)
  if(exploreData&&!force){drawExplore(exploreData);return;}
  body.innerHTML=`
    <div class="empty" style="height:auto;padding:60px 0">
      <div style="font-size:50px;animation:spin 1s linear infinite;display:inline-block">⏳</div>
      <h2 style="margin-top:14px">Loading suggestions…</h2>
      <p style="opacity:.85;font-size:13px">Fetching curated playlists from JioSaavn</p>
    </div>`;
  try{
    // Fetch all sections in parallel
    const settled=await Promise.allSettled(
      EXPLORE_SECTIONS.map(s=>fetchExplorePlaylists(s.query).then(list=>({sec:s,list})))
    );
    const sections=settled
      .filter(r=>r.status==='fulfilled'&&r.value.list.length)
      .map(r=>r.value);
    if(!sections.length){
      body.innerHTML=`
        <div class="empty" style="height:auto;padding:40px 0">
          <div class="big-ico"><svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg></div>
          <h2>Couldn't load Explore</h2>
          <p style="opacity:.85;max-width:420px;margin-top:6px">The JioSaavn API may be unreachable right now.</p>
          <button class="pill-btn accent" style="margin-top:14px" onclick="exploreData=null;loadExplore(true)">🔄 Retry</button>
        </div>`;
      return;
    }
    exploreData=sections;
    drawExplore(sections);
  }catch(e){
    console.error('[Explore]',e);
    body.innerHTML=`<div class="empty" style="height:auto;padding:40px 0"><div class="big-ico">⚠️</div>
      <h2>Couldn't load Explore</h2><p style="opacity:.78">${esc(e.message)}</p>
      <button class="pill-btn accent" style="margin-top:14px" onclick="exploreData=null;loadExplore(true)">🔄 Retry</button></div>`;
  }
}

function drawExplore(sections){
  const body=document.getElementById('exploreBody');
  if(!body)return;
  let h='';
  sections.forEach(({sec,list})=>{
    h+=`<div class="row-section"><div class="row-head"><h3>${esc(sec.title)}</h3></div><div class="hscroll">`;
    list.forEach(p=>{
      // store for click handler
      explorePlaylistCache[p.id]=explorePlaylistCache[p.id]||{meta:p,songs:null};
      h+=`<div class="card explore-card" data-pl="${p.id}">
        <div class="art">
          <img src="${p.art}" loading="lazy" onerror="this.style.display='none'" alt="Track artwork">
          <div class="play-ov">▶</div>
        </div>
        <div class="c-title">${esc(p.name)}</div>
        <div class="c-sub">${p.songCount?p.songCount+' songs':'Playlist'}${p.language?' · '+esc(p.language.replace(/^\w/,c=>c.toUpperCase())):''}</div>
      </div>`;
    });
    h+=`</div></div>`;
  });
  body.innerHTML=h;
  body.querySelectorAll('.explore-card').forEach(card=>{
    card.onclick=()=>setView('saavnPlaylist',card.dataset.pl);
  });
}

//============================ SAAVN PLAYLIST DETAIL ============================
async function renderSaavnPlaylist(id){
  const cached=explorePlaylistCache[id];
  const meta=cached?cached.meta:null;
  main.innerHTML=`
    <div style="display:flex;gap:24px;align-items:flex-end;margin-bottom:24px;flex-wrap:wrap">
      <img id="splCover" src="${meta?meta.art:''}" style="width:200px;height:200px;border-radius:14px;object-fit:cover;box-shadow:0 12px 40px rgba(0,0,0,.5)" onerror="this.style.display='none'" alt="Featured playlist cover artwork">
      <div style="flex:1;min-width:240px">
        <div style="font-size:12px;opacity:.85;font-weight:600;text-transform:uppercase;letter-spacing:.6px">JioSaavn Playlist</div>
        <div id="splName" style="font-size:34px;font-weight:800;line-height:1.1;margin:6px 0">${meta?esc(meta.name):'Loading…'}</div>
        <div id="splMeta" style="opacity:.85;font-size:13px">${meta&&meta.songCount?meta.songCount+' songs':''}</div>
        <div style="display:flex;gap:10px;margin-top:16px;flex-wrap:wrap">
          <button class="pill-btn accent" id="splPlay">▶ Play All</button>
          <button class="pill-btn" id="splShuffle">🔀 Shuffle</button>
          <button class="pill-btn" id="splBack">← Explore</button>
        </div>
      </div>
    </div>
    <div id="splBody"></div>`;
  document.getElementById('splBack').onclick=()=>setView('explore');
  const body=document.getElementById('splBody');
  body.innerHTML=`<div class="empty" style="height:auto;padding:50px 0">
    <div style="font-size:50px;animation:spin 1s linear infinite;display:inline-block">⏳</div>
    <h2 style="margin-top:14px">Loading playlist…</h2></div>`;

  let songs2=cached&&cached.songs;
  if(!songs2){
    try{
      const json=await saavnFetch('/playlists?id='+encodeURIComponent(id)+'&limit=100');
      // User navigated away while fetching — abandon rather than touch detached DOM.
      if(currentView!=='saavnPlaylist'||currentParam!==id)return;
      const data=json?.data||json;
      // Update header meta from full response
      if(data){
        const pm={id,name:cleanHtml(data.name||(meta&&meta.name)||'Playlist'),
          art:pickBest(data.image)||(meta&&meta.art)||'',songCount:data.songCount||0};
        explorePlaylistCache[id]=explorePlaylistCache[id]||{};
        explorePlaylistCache[id].meta=pm;
        document.getElementById('splName').textContent=pm.name;
        if(pm.art){const c=document.getElementById('splCover');c.src=pm.art;c.style.display='';}
      }
      const rawSongs=data?.songs||[];
      songs2=rawSongs.map(mapSaavnSong).filter(s=>s.streamUrl);
      explorePlaylistCache[id]=explorePlaylistCache[id]||{};
      explorePlaylistCache[id].songs=songs2;
    }catch(e){
      console.error('[Saavn playlist]',e);
      body.innerHTML=`<div class="empty" style="height:auto;padding:40px 0"><div class="big-ico">⚠️</div>
        <h2>Couldn't load playlist</h2><p style="opacity:.78">${esc(e.message)}</p></div>`;
      return;
    }
  }

  if(!songs2.length){
    body.innerHTML=`<div class="empty" style="height:auto;padding:40px 0"><div class="big-ico">🎵</div>
      <h2>No playable songs found</h2></div>`;
    return;
  }
  document.getElementById('splMeta').textContent=songs2.length+' songs';

  const ids=songs2.map(s=>s.id);
  document.getElementById('splPlay').onclick=()=>{shuffle=false;updatePlayUI&&updatePlayUI();playSaavnPlaylistQueue(ids,ids[0]);};
  document.getElementById('splShuffle').onclick=()=>{shuffle=true;updatePlayUI&&updatePlayUI();playSaavnPlaylistQueue(ids,ids[0]);};

  let h=songGridHTML(songs2);
  body.innerHTML=h;
  const bind=nodes=>{
    (nodes||[...body.querySelectorAll('.song-row')]).forEach(row=>{
      const sid=row.dataset.id;
      row.ondblclick=e=>{if(e.target.dataset.love)return;playSaavnPlaylistQueue(ids,sid);};
      row.onclick=e=>{if(e.target.dataset.love){toggleLove(sid,e.target);}};
      row.oncontextmenu=e=>{e.preventDefault();showSongContext(e,sid);};
    });
  };
  _gridChunkDone=bind;   // keep later chunks wired up as they land
  bind();
  highlightPlaying();
}

function playSaavnPlaylistQueue(ids,startId){
  queue=ids.slice();
  const idx=queue.indexOf(startId);
  const start=idx<0?0:idx;
  if(shuffle)shuffleQueue(start);
  playSong(queue[shuffle?0:start]);
}

//=================== INFINITE PLAYBACK ===================
// Fetches related (suggested) songs from the JioSaavn API and appends them
// to the queue, so playback never stops. Only works for online songs.
async function fetchSuggestions(saavnId, limit=15){
  try{
    const json=await saavnFetch('/songs/'+encodeURIComponent(saavnId)+'/suggestions?limit='+limit);
    const arr=(json&&json.data)||json;
    if(!Array.isArray(arr))return [];
    return arr.map(mapSaavnSong).filter(s=>s.streamUrl);
  }catch(e){console.warn('[Infinite] suggestions failed:',e.message);return [];}
}
// For a song without a JioSaavn id (local import or demo track), find its closest
// online match so we can still build a related-songs radio around it. Cached per
// song id so replays don't re-search. Returns a saavnId, or '' if none found.
const seedSaavnIdCache={};
async function resolveSeedSaavnId(song){
  if(!song)return '';
  if(song.saavnId)return song.saavnId;
  if(seedSaavnIdCache[song.id]!==undefined)return seedSaavnIdCache[song.id];
  const primaryArtist=String(song.artist||'').split(',')[0].trim();
  const q=((song.title||'')+' '+primaryArtist).trim();
  let id='';
  try{
    const json=await saavnFetch('/search/songs?query='+encodeURIComponent(q)+'&limit=10');
    let results=[];
    if(Array.isArray(json?.data?.results))results=json.data.results;
    else if(Array.isArray(json?.results))results=json.results;
    else if(Array.isArray(json?.data?.songs?.results))results=json.data.songs.results;
    else if(Array.isArray(json))results=json;
    const ranked=rankSaavnResults(results.map(mapSaavnSong).filter(s=>s.streamUrl),q);
    id=ranked[0]?.saavnId||'';
  }catch(e){console.warn('[Radio seed] resolve failed:',e.message);}
  seedSaavnIdCache[song.id]=id;
  return id;
}
//=================== PERSONALIZED RECOMMENDATIONS (YT-Music-style "Up Next") ===================
// The up-next queue is built from THREE signals, not just the current song:
//   1. Songs related to what's playing now (JioSaavn suggestions)
//   2. Your taste profile — artists you play a lot, like, and played recently
//   3. Popularity / quality as gentle tiebreakers
// Candidates from all seeds are scored, de-duplicated, filtered against your
// recent history, and capped per-artist for variety.

// Artist-affinity map built from play counts, likes, and recent history.
// Higher score = you listen to this artist more. Normalised artist name -> weight.
function buildTasteProfile(){
  const artist={};
  const bump=(name,w)=>{const a=saavnNorm(String(name||'').split(',')[0]);if(a)artist[a]=(artist[a]||0)+w;};
  Object.keys(playCounts||{}).forEach(id=>{const s=getSongById(id);if(s)bump(s.artist,Math.min(6,playCounts[id]));});
  Object.keys(loves||{}).forEach(id=>{const s=getSongById(id);if(s)bump(s.artist,4);});      // a like is a strong signal
  (history||[]).slice(0,60).forEach((e,i)=>{const s=e.song||getSongById(e.id);if(s)bump(s.artist,Math.max(0.5,2.5-i*0.03));});
  return artist;
}
// Called when the queue is nearly exhausted. Builds the next songs ENTIRELY from
// the current track's neighborhood (its related songs + related-of-related), like
// YouTube Music's autoplay. Your taste (history/likes) only re-ranks that related
// pool — it never injects unrelated favourites, so suggestions stay on-topic.
// Works for local/demo songs too (their online match is resolved first).
// Infinite playback appends ~15 tracks whenever the queue nears its end and
// nothing ever dropped the tracks already played, so a long session grew the queue
// without bound — while every track change re-serialises it (saveAll,
// saveNowPlayingState) and rebuilds the entire list (renderQueue). Keep a generous
// window of played entries behind the cursor and discard the rest.
const QUEUE_TRIM_AT=300;     // only trim once the queue is at least this long
const QUEUE_KEEP_BEHIND=40;  // played entries retained so prevSong still works
function trimPlayedQueue(){
  if(queue.length<=QUEUE_TRIM_AT||currentIndex<=QUEUE_KEEP_BEHIND)return false;
  const drop=currentIndex-QUEUE_KEEP_BEHIND;
  queue=queue.slice(drop);
  currentIndex-=drop;
  // The auto-crossfade guard key embeds the queue index, so a stale key could
  // otherwise suppress the next crossfade once indices shift.
  autoTransitionStartedFor=null;
  return true;
}
async function maybeExtendQueue(){
  if(!infinitePlay||infiniteFetching)return;
  // Only extend when we're at/near the end of the queue
  if(currentIndex < queue.length-2)return;
  // Anchor on the current song, falling back to the most recent song in the queue.
  let seed=currentSong();
  if(!seed){
    for(let i=queue.length-1;i>=0;i--){const s=getSongById(queue[i]);if(s){seed=s;break;}}
  }
  if(!seed)return;
  infiniteFetching=true;
  try{
    const seedId=await resolveSeedSaavnId(seed);
    if(!seedId)return; // no online match — leave the queue as-is rather than guess
    const taste=buildTasteProfile();
    const currentArtist=saavnNorm(String(seed.artist||'').split(',')[0]);

    // 1) Direct related songs for the current track (the primary, most-relevant pool).
    const primary=await fetchSuggestions(seedId,25);
    // 2) 2-hop expansion: related songs of the closest related tracks. Staying one
    //    hop out keeps everything in the same musical neighborhood (YT-style graph).
    const hopIds=primary.slice(0,3).map(s=>s.saavnId).filter(Boolean);
    const hopLists=await Promise.all(hopIds.map(id=>fetchSuggestions(id,12)));

    // Tally candidates. Co-occurrence (recommended by several related tracks) is the
    // strongest relatedness signal; being directly in the current song's list is next.
    const byKey={};
    const consider=(s,pos,inPrimary)=>{
      if(!s||!s.streamUrl)return;
      const k=saavnKey(s);
      if(saavnNorm(s.title)===saavnNorm(seed.title))return; // skip the seed itself
      if(!byKey[k])byKey[k]={s,count:0,bestPos:99,inPrimary:false};
      byKey[k].count++;
      byKey[k].bestPos=Math.min(byKey[k].bestPos,pos);
      if(inPrimary)byKey[k].inPrimary=true;
    };
    primary.forEach((s,i)=>consider(s,i,true));
    hopLists.forEach(list=>list.forEach((s,i)=>consider(s,i,false)));

    // Score: RELATEDNESS dominates; personal taste is a small capped nudge only.
    const scored=Object.values(byKey).map(({s,count,bestPos,inPrimary})=>{
      let sc=0;
      if(inPrimary)sc+=40;                             // directly related to the current song
      sc+=count*9;                                     // recommended by multiple related tracks
      sc+=Math.max(0,25-bestPos);                      // ranked high in a related list
      const a=saavnNorm(String(s.artist||'').split(',')[0]);
      sc+=Math.min(10,(taste[a]||0)*1.2);              // personal affinity — CAPPED so it can't override relatedness
      if(a===currentArtist)sc+=5;                      // continuity with the current artist
      if(s.popularity>0)sc+=Math.min(3,Math.log10(s.popularity+1));
      return {s,score:sc};
    });
    scored.sort((a,b)=>b.score-a.score);

    // The fetches above take seconds — if the user started a different queue in
    // the meantime (e.g. clicked a search result), these related songs belong to
    // the OLD seed and would pollute the new radio. Bail out.
    const cur=currentSong();
    if(cur&&cur.id!==seed.id)return;
    // Dedupe, drop already-played/queued/junk, cap per artist for variety.
    const clean=refineRecommendations(scored.map(x=>x.s),{maxPerArtist:3}).slice(0,15);
    let added=0;
    clean.forEach(s=>{if(!queue.includes(s.id)){queue.push(s.id);added++;}});
    if(added){trimPlayedQueue();saveAll();renderQueue();console.info('[Up Next] added',added,'related songs');}
  }finally{
    infiniteFetching=false;
  }
}

// Lyrics-specific API bases for JioSaavn lyrics endpoint.
function cleanLyricText(raw){
  return String(raw||'')
    .replace(/<br\s*\/?>/gi,'\n')
    .replace(/<[^>]+>/g,'')
    .replace(/&quot;/g,'"').replace(/&amp;/g,'&')
    .replace(/&#0?39;/g,"'").replace(/&apos;/g,"'")
    .replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&nbsp;/g,' ')
    .replace(/\r\n/g,'\n').replace(/\r/g,'\n')
    .replace(/\n{3,}/g,'\n\n').trim();
}
// Normalise a track/artist string for matching (drop "(From ...)", "feat.", etc.)
function normTitle(t){
  return String(t||'')
    .replace(/\((?:from|feat\.?|featuring)[^)]*\)/gi,'')
    .replace(/\[[^\]]*\]/g,'')
    .replace(/\s*-\s*(?:from|feat\.?|featuring).*/i,'')
    .replace(/&quot;/g,'"').replace(/&amp;/g,'&')
    .trim();
}
function firstArtist(a){return String(a||'').split(/[,&]|feat\.?|ft\.?/i)[0].trim();}

// ---- Binimum (https://lyrics-api.binimum.org): Better Lyrics' word/syllable
// source (Apple-style TTML). CORS-open but blocks datacenter IPs, so it must be
// called from the BROWSER (here), not from the Vercel backend.
async function fetchFromBinimum(song){
  const title=normTitle(song.title), artist=firstArtist(song.artist);
  if(!title)return null;
  try{
    const q=encodeURIComponent((title+' '+artist).replace(/\s+/g,' ').trim());
    const res=await fetchWithTimeout('https://lyrics-api.binimum.org/?q='+q,LYRICS_FETCH_TIMEOUT_MS);
    if(!res.ok)return null;
    const j=await res.json();
    const results=Array.isArray(j&&j.results)?j.results:[];
    if(!results.length)return null;
    const dur=Math.round(song.duration||0);
    const rank=t=>t==='word'||t==='syllable'?2:t==='line'?1:0;
    // Guard against fuzzy-search mismatches: require a title match (normalised,
    // ignoring punctuation/case) and a plausible duration when both are known.
    const canon=s=>String(s||'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
    const wantTitle=canon(title);
    const cands=results
      .filter(x=>x.lyricsUrl)
      .filter(x=>{const got=canon(x.track_name);return !wantTitle||!got||got.includes(wantTitle)||wantTitle.includes(got);})
      .filter(x=>!dur||!x.duration||Math.abs(x.duration-dur)<=7)
      .sort((a,b)=>rank(b.timing_type)-rank(a.timing_type)||
        (dur?Math.abs((a.duration||dur)-dur)-Math.abs((b.duration||dur)-dur):0));
    const best=cands[0];
    if(!best)return null;
    const tr=await fetchWithTimeout(best.lyricsUrl,LYRICS_FETCH_TIMEOUT_MS);
    if(!tr.ok)return null;
    return ttmlToLrc(await tr.text());
  }catch(e){return null;}
}

// ---- Unison (https://unison.boidu.dev): Better Lyrics' community lyrics platform.
// CORS-open, no auth needed for reads. Returns { format: ttml|lrc|plain, lyrics }.
// TTML (word/syllable synced) is converted to enhanced LRC so parseLRC handles it.
function fmtLrcTs(sec){
  const m=Math.floor(sec/60), s=(sec-m*60);
  return String(m).padStart(2,'0')+':'+s.toFixed(2).padStart(5,'0');
}
// Sources that carry a real per-word END (TTML `end=`) let us mark where a word
// actually stops singing. Enhanced LRC has no end syntax, so we encode it the
// conventional way: a bare <ts> tag following the word. parseLRC reads those
// back as word ends; older parsers simply ignore them, so this stays readable
// by anything that already understood the format.
// The tag is only worth emitting when a real pause follows — if the next word
// starts immediately, its own start tag already bounds this one.
const TTML_GAP_EPS=0.08;
function emitWordTags(toks,lineBegin){
  const parts=[];
  toks.forEach((w,i)=>{
    parts.push('<'+fmtLrcTs(w.t!=null?w.t:lineBegin)+'>'+w.txt);
    if(w.e==null)return;
    const nt=i+1<toks.length?toks[i+1].t:null;
    // Always close the final word; mid-line, only when a gap follows.
    if(nt==null||nt-w.e>TTML_GAP_EPS)parts.push('<'+fmtLrcTs(w.e)+'>');
  });
  return parts.join(' ');
}
// Parse a TTML clock value ("12.34s", "00:12.34", "1:02:03.4") to seconds.
function ttmlClock(v){
  if(!v)return null;
  v=String(v).trim();
  if(/^[\d.]+s$/.test(v))return parseFloat(v);
  if(/^[\d.]+ms$/.test(v))return parseFloat(v)/1000;
  const p=v.split(':').map(parseFloat);
  if(p.some(isNaN))return null;
  if(p.length===3)return p[0]*3600+p[1]*60+p[2];
  if(p.length===2)return p[0]*60+p[1];
  return p[0];
}
// Convert TTML timed-text into enhanced LRC ("[mm:ss.xx] <mm:ss.xx>word ...").
function ttmlToLrc(raw){
  try{
    const doc=new DOMParser().parseFromString(raw,'text/xml');
    if(doc.querySelector('parsererror'))return null;
    const ps=[...doc.querySelectorAll('p')];
    if(!ps.length)return null;
    const out=[];
    for(const p of ps){
      const begin=ttmlClock(p.getAttribute('begin'));
      if(begin==null)continue;
      const spans=[...p.querySelectorAll('span')].filter(s=>s.getAttribute('begin'));
      if(spans.length){
        // Word/syllable-level: emit enhanced LRC word tags.
        const toks=spans.map(s=>({
          t:ttmlClock(s.getAttribute('begin')),
          e:ttmlClock(s.getAttribute('end')),
          txt:(s.textContent||'').trim(),
        })).filter(x=>x.txt);
        const words=emitWordTags(toks,begin);
        if(words)out.push('['+fmtLrcTs(begin)+'] '+words);
      }else{
        const txt=(p.textContent||'').trim();
        out.push('['+fmtLrcTs(begin)+'] '+txt);
      }
    }
    return out.length?out.join('\n'):null;
  }catch(e){return null;}
}
async function fetchFromUnison(song){
  const title=normTitle(song.title), artist=firstArtist(song.artist);
  if(!title||!artist)return null;
  try{
    const q='song='+encodeURIComponent(title)+'&artist='+encodeURIComponent(artist)+
      (song.duration?'&duration='+Math.round(song.duration):'');
    const res=await fetchWithTimeout('https://unison.boidu.dev/lyrics?'+q,LYRICS_FETCH_TIMEOUT_MS);
    if(!res.ok)return null;
    const j=await res.json();
    const d=j&&j.data;
    if(!d||!d.lyrics)return null;
    if(d.format==='ttml'){const lrc=ttmlToLrc(d.lyrics);if(lrc)return lrc;}
    return cleanLyricText(d.lyrics)||null;
  }catch(e){return null;}
}

// Generic online lyrics fetcher used by ALL songs (online + imported).
// Backend /api/lyrics (Musixmatch word-synced → Unison → LRCLib) is the primary
// path; direct Unison is raced alongside. Best result wins by quality:
// word-synced (enhanced LRC <mm:ss.xx> tags) > line-synced > plain.
function hasWordTags(lrc){return /<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>/.test(lrc||'');}
function hasLineTags(lrc){return /\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/.test(lrc||'');}
function lyricQuality(lrc){return hasWordTags(lrc)?3:hasLineTags(lrc)?2:lrc&&lrc.trim()?1:0;}
async function fetchFromBackendLyrics(song){
  if(!USE_BACKEND)return null;
  try{
    const q='title='+encodeURIComponent(song.title||'')+
      '&artist='+encodeURIComponent(String(song.artist||'').split(',')[0])+
      (song.duration?'&duration='+encodeURIComponent(Math.round(song.duration)):'');
    const res=await fetchWithTimeout(WAVELY_API+'/lyrics?'+q,LYRICS_FETCH_TIMEOUT_MS);
    if(!res.ok)return null;
    const j=await res.json();
    return (j&&(j.synced||j.plain))||null;
  }catch(e){return null;}
}
async function fetchLyricsOnline(song){
  if(lyricsStore[song.id])return lyricsStore[song.id];
  if(lyricsFetchMisses.has(song.id))return null;
  if(lyricsFetchPromises.has(song.id))return lyricsFetchPromises.get(song.id);
  const writeVersion=lyricsWriteVersion[song.id]||0;
  const job=(async()=>{
    const results=(await Promise.allSettled([fetchFromBinimum(song),fetchFromBackendLyrics(song),fetchFromUnison(song)]))
      .map(r=>r.status==='fulfilled'?r.value:null).filter(Boolean);
    const lrc=results.sort((a,b)=>lyricQuality(b)-lyricQuality(a))[0]||null;
    if(lrc&&lrc.trim()){
      if((lyricsWriteVersion[song.id]||0)!==writeVersion)return lyricsStore[song.id]||null;
      if(lyricsStore[song.id])return lyricsStore[song.id];
      lyricsStore[song.id]=lrc.trim();
      LS.set('music_player_lyrics',lyricsStore);
      console.info('[Lyrics] found for',song.title,'(quality:',['none','plain','synced','word'][lyricQuality(lrc)]+')');
      return lyricsStore[song.id];
    }
    lyricsFetchMisses.add(song.id);
    console.warn('[Lyrics] none found for',song.artist,'-',song.title);
    return null;
  })();
  lyricsFetchPromises.set(song.id,job);
  try{return await job;}
  finally{if(lyricsFetchPromises.get(song.id)===job)lyricsFetchPromises.delete(song.id);}
}

function renderSaavn(){
  const recent=LS.get('saavn_recent',[]);
  let h=`
    <div class="view-title" style="display:flex;align-items:center;gap:12px">
      <span style="font-size:28px">🟢</span> JioSaavn
      <span style="font-size:13px;font-weight:400;opacity:.85;margin-left:4px">Stream millions of songs</span>
    </div>
    <div id="saavnSearchWrap" style="display:flex;gap:10px;max-width:600px;margin-bottom:14px">
      <div style="position:relative;flex:1">
        <span style="position:absolute;left:13px;top:50%;transform:translateY(-50%);opacity:.85;font-size:16px;pointer-events:none">🔍</span>
        <input id="saavnInput" placeholder="Search songs, artists, albums…"
          style="width:100%;height:46px;border-radius:12px;border:1.5px solid var(--glass-border);
          background:rgba(255,255,255,0.1);color:#fff;padding:0 14px 0 40px;font-size:15px;
          outline:none;font-family:inherit;transition:.2s"
          autocomplete="off" spellcheck="false">
      </div>
      <button id="saavnGo" class="pill-btn accent" style="margin:0;height:46px;padding:0 22px;font-size:15px">Search</button>
    </div>`;
  if(recent.length){
    h+=`<div style="margin-bottom:18px;font-size:13px">
      <span style="opacity:.85;margin-right:8px;font-weight:600;text-transform:uppercase;font-size:11px;letter-spacing:.5px">Recent</span>`+
      recent.map(r=>`<span class="saavn-recent" data-q="${esc(r)}"
        style="cursor:pointer;margin-right:10px;padding:3px 10px;border-radius:20px;
        background:rgba(255,255,255,0.1);font-size:12px;border:1px solid rgba(255,255,255,0.15)">${esc(r)}</span>`).join('')+`</div>`;
  }
  h+=`<div id="saavnResultsBox"></div>`;
  main.innerHTML=h;

  const input=document.getElementById('saavnInput');
  input.value=saavnLastQuery;
  // Focus ring on input
  input.onfocus=()=>input.style.borderColor='var(--color-accent)';
  input.onblur=()=>input.style.borderColor='var(--glass-border)';
  input.oninput=e=>{
    saavnLastQuery=e.target.value;
    clearTimeout(saavnSearchTimer);
    saavnSearchTimer=setTimeout(()=>doSaavnSearch(e.target.value),450);
  };
  input.onkeydown=e=>{
    if(e.key==='Enter'){clearTimeout(saavnSearchTimer);doSaavnSearch(input.value);}
  };
  document.getElementById('saavnGo').onclick=()=>{clearTimeout(saavnSearchTimer);doSaavnSearch(input.value);};
  main.querySelectorAll('.saavn-recent').forEach(el=>{
    el.onclick=()=>{input.value=el.dataset.q;saavnLastQuery=el.dataset.q;doSaavnSearch(el.dataset.q);};
  });
  // Restore results if user navigated away and came back
  if(saavnResults.length)renderSaavnResults();
  // Auto-focus after paint
  requestAnimationFrame(()=>input.focus());
}

//=================== PLAYLISTS ===================
function playlistCover(p){
  if(p.cover)return p.cover;
  const arts=(p.songs||[]).map(id=>getSongById(id)?.art).filter(Boolean).slice(0,4);
  if(!arts.length)return genArt(hashCode(p.name),'PL');
  return arts[0];
}
function renderPlaylistSidebar(){
  const list=document.getElementById('playlistList');list.innerHTML='';
  allPlaylistCards().forEach(p=>{
    const d=document.createElement('div');d.className='side-item';d.dataset.plid=p.id;
    d.innerHTML=`<img class="pl-cover" src="${playlistCover(p)}" alt="Playlist cover artwork"><span>${esc(p.name)}</span>`;
    d.onclick=()=>setView('playlist',p.id);
    d.oncontextmenu=e=>{e.preventDefault();showPlaylistContext(e,p.id);};
    d.ondragover=e=>{e.preventDefault();d.classList.add('drag-over');};
    d.ondragleave=()=>d.classList.remove('drag-over');
    d.ondrop=e=>{e.preventDefault();d.classList.remove('drag-over');const sid=e.dataTransfer.getData('songId');if(sid)addToPlaylist(p.id,sid);};
    list.appendChild(d);
  });
}
function newPlaylist(name){const p={id:'pl_'+Date.now(),name:name||'New Playlist',songs:[],desc:''};playlists.push(p);savePlaylists();renderPlaylistSidebar();return p;}
function createPlaylistFromPrompt(seedId=''){
  const name=prompt('Playlist name','New Playlist');
  if(!name)return null;
  const p=newPlaylist(name.trim()||'New Playlist');
  if(seedId)addToPlaylist(p.id,seedId);
  setView('playlist',p.id);
  return p;
}
function addToPlaylist(pid,sid){
  if(!rememberPlaylistSong(sid))return;
  if(pid==='liked'){
    if(!loves[sid]){loves[sid]=true;saveAll();toast('Added to Liked Songs');}
    if(queue[currentIndex]===sid)updateHeartUI(sid);
    renderPlaylistSidebar();
    if(currentView==='playlist'&&currentParam==='liked')render('playlist','liked');
    return;
  }
  const p=playlists.find(x=>x.id===pid);if(!p)return;
  if(!p.songs.includes(sid)){p.songs.push(sid);savePlaylists();renderPlaylistSidebar();toast('Added to '+p.name);}
  else toast('Already in '+p.name);
  if(currentView==='playlist'&&currentParam===pid)render('playlist',pid);
}
function removeFromPlaylist(pid,sid){
  if(pid==='liked'){
    delete loves[sid];saveAll();render('playlist','liked');renderPlaylistSidebar();if(queue[currentIndex]===sid)updateHeartUI(sid);return;
  }
  const p=playlists.find(x=>x.id===pid);if(!p)return;
  p.songs=p.songs.filter(s=>s!==sid);savePlaylists();render('playlist',pid);renderPlaylistSidebar();
}
function renamePlaylist(pid,name){const p=playlists.find(x=>x.id===pid);if(p){p.name=name.trim()||p.name;savePlaylists();renderPlaylistSidebar();}}
function deletePlaylist(pid){playlists=playlists.filter(p=>p.id!==pid);savePlaylists();renderPlaylistSidebar();if(currentView==='playlist')setView('songs');}
function duplicatePlaylist(pid){const p=playlists.find(x=>x.id===pid);const c={...p,id:'pl_'+Date.now(),name:p.name+' Copy',songs:[...p.songs]};playlists.push(c);savePlaylists();renderPlaylistSidebar();}
function exportM3U(pid){const p=resolvePlaylist(pid);let m='#EXTM3U\n';p.songs.forEach(sid=>{const s=getSongById(sid);if(s)m+=`#EXTINF:${Math.round(s.duration||0)},${s.artist} - ${s.title}\n${s.streamUrl||s.title+'.wav'}\n`;});
  download(p.name+'.m3u',new Blob([m],{type:'audio/x-mpegurl'}));}

function addToQueue(id,{silent=false}={}){
  if(!getSongById(id))return;
  if(queue.includes(id)){if(!silent)toast('Already in queue');return;}
  queue.push(id);
  saveAll();renderQueue();preloadNextSong();
  if(!silent)toast('Added to queue');
}

//=================== CONTEXT MENUS ===================
const ctx=document.getElementById('ctxMenu');
function showSongContext(e,id){
  // Derived built-ins (Heavy Rotation, Recently Added) are computed lists —
  // addToPlaylist can't insert into them; only Liked + user playlists belong here.
  const plSub=allPlaylistCards().filter(p=>!p.builtin||p.id==='liked').map(p=>`<div class="ctx-item" onclick="addToPlaylist('${p.id}','${id}');hideCtx()">${p.builtin?'♥ ':''}${esc(p.name)}</div>`).join('')+
    `<div class="ctx-sep"></div><div class="ctx-item" onclick="createPlaylistFromPrompt('${id}');hideCtx()">New Playlist…</div>`;
  const s=getSongById(id);
  if(!s)return;
  const isLocal=songs.some(x=>x.id===id);
  ctx.innerHTML=`
    <div class="ctx-item" onclick="playSong('${id}');hideCtx()">▶ Play Now</div>
    <div class="ctx-item" onclick="playRadio('${id}');hideCtx()">✨ Play with Suggestions</div>
    <div class="ctx-item" onclick="playNext('${id}');hideCtx()">⏭ Play Next</div>
    <div class="ctx-item" onclick="addToQueue('${id}');hideCtx()">⊕ Add to Queue</div>
    <div class="ctx-sep"></div>
    <div class="ctx-item" onclick="toggleLove('${id}');hideCtx()">♥ Love</div>
    <div class="ctx-sep"></div>
    <div class="ctx-item has-sub">＋ Add to Playlist ▸<div class="ctx-sub">${plSub}</div></div>
    <div class="ctx-sep"></div>
    ${isLocal?`<div class="ctx-item" onclick="openInfoModal('${id}');hideCtx()">ℹ Get Info</div>`:''}
    <div class="ctx-item" onclick="setView('artist',${jsStr(s.artist)});hideCtx()">↗ Go to Artist</div>
    <div class="ctx-item" onclick="setView('album',${jsStr(s.album+'|'+s.artist)});hideCtx()">💿 Go to Album</div>
    <div class="ctx-sep"></div>
    <div class="ctx-item" onclick="downloadSong('${id}');hideCtx()">↓ Download</div>
    ${isLocal?`<div class="ctx-item" onclick="deleteSong('${id}');hideCtx()">✕ Delete from Library</div>`:''}`;
  posCtx(e);
}
function showPlaylistContext(e,pid){
  const p=resolvePlaylist(pid);if(!p)return;
  ctx.innerHTML=`<div class="ctx-item" onclick="setView('playlist','${pid}');hideCtx()">Open</div>
    ${p.builtin?'':`
    <div class="ctx-item" onclick="let n=prompt('Rename');if(n)renamePlaylist('${pid}',n);hideCtx()">Rename</div>
    <div class="ctx-item" onclick="duplicatePlaylist('${pid}');hideCtx()">Duplicate</div>`}
    <div class="ctx-item" onclick="exportM3U('${pid}');hideCtx()">Export as M3U</div>
    ${p.builtin?'':`
    <div class="ctx-sep"></div>
    <div class="ctx-item" onclick="if(confirm('Delete playlist?'))deletePlaylist('${pid}');hideCtx()">Delete</div>`}`;
  posCtx(e);
}
function posCtx(e){ctx.classList.add('show');ctx.style.left=Math.min(e.clientX,innerWidth-220)+'px';ctx.style.top=Math.min(e.clientY,innerHeight-300)+'px';}
function hideCtx(){ctx.classList.remove('show');}
document.addEventListener('click',e=>{if(!ctx.contains(e.target))hideCtx();});

function playNext(id){if(currentIndex<0){playSong(id);return;}queue.splice(currentIndex+1,0,id);saveAll();renderQueue();preloadNextSong();toast('Playing next');}
async function downloadSong(id){
  // getSongById, not songs.find: online/history-only tracks are resolvable but are
  // deliberately not members of the library array.
  const s=getSongById(id);
  if(s&&s.online&&s.streamUrl){downloadSaavnSong(id);return;}
  const b=await idbGet('audio_blobs',id);
  if(!b){toast('Audio not found');return;}
  const song=s||{id,title:'song'};
  // Cap metadata lookups so a slow fetch can't stall the local-file download.
  const [lyrics,cover]=await Promise.all([
    raceTimeout(lyricsForDownload(song),2000,''),
    raceTimeout(fetchCoverForDownload(song),2000,null)
  ]);
  let finalBlob=b, embedded={embedded:false};
  try{
    embedded=await embedLyricsInAudioBlob(b,song,lyrics,cover,(s?.format||'').toLowerCase(),syltPairsForDownload(song));
    finalBlob=embedded.blob;
  }catch(e){console.warn('[Tag embed]',e);}
  const ext=(s?.format||'wav').toLowerCase();
  download((s&&s.title||'song')+'.'+ext,finalBlob);
  if(embedded.embedded){
    const bits=[embedded.hasLyrics&&'lyrics',embedded.hasCover&&'cover'].filter(Boolean).join(' + ');
    toast(`Downloaded${bits?' with '+bits:''}`);
  }else toast('Downloaded');
}
function deleteSong(id){if(!confirm('Delete from library?'))return;songs=songs.filter(s=>s.id!==id);delete playCounts[id];delete loves[id];delete ratings[id];historyDirty=true;
  // Also drop it from the queue and keep currentIndex pointing at the same song.
  const qi=queue.indexOf(id);
  if(qi>=0){
    queue=queue.filter(x=>x!==id);
    if(qi<currentIndex)currentIndex--;
    else if(qi===currentIndex){
      if(currentIndex>=queue.length)currentIndex=queue.length-1;
      pausePlayback();
    }
  }
  // Purge every OTHER record that can still resolve this id, or the track comes
  // back: restoreHistorySong and getSongById would keep handing out a snapshot of
  // a song whose audio blob has already been deleted.
  history=history.filter(e=>e.id!==id);
  delete historySongCache[id];
  if(playlistSongStore[id]){delete playlistSongStore[id];savePlaylistSongStore();}
  // Remove the id from every playlist and drop stored lyrics/offset so nothing dangles.
  playlists.forEach(p=>{if(Array.isArray(p.songs))p.songs=p.songs.filter(x=>x!==id);});
  savePlaylists();
  delete lyricsStore[id];
  LS.set('music_player_lyrics',lyricsStore); // saveAll() does not cover this key
  if(typeof lyricsOffsetStore!=='undefined')delete lyricsOffsetStore[id];
  idbDel('audio_blobs',id);saveSongs();saveAll();render(currentView);renderPlaylistSidebar();renderQueue();toast('Deleted');}

//=================== MODALS ===================
const modalBg=document.getElementById('modalBg'),modalBox=document.getElementById('modalBox');
let _modalLastFocus=null;
function openModal(html){
  _modalLastFocus=document.activeElement;
  modalBox.innerHTML=`<span class="close-x" role="button" tabindex="0" aria-label="Close dialog" onclick="closeModal()">✕</span>`+html;
  modalBg.classList.add('show');
  modalBg.setAttribute('role','dialog');
  modalBg.setAttribute('aria-modal','true');
  const f=modalBox.querySelector('input,button,select,textarea,[tabindex]');
  if(f)f.focus();
}
function closeModal(){
  if(!modalBg.classList.contains('show'))return;
  modalBg.classList.remove('show');
  modalBg.removeAttribute('role');
  modalBg.removeAttribute('aria-modal');
  if(_modalLastFocus&&_modalLastFocus.focus&&document.body.contains(_modalLastFocus))_modalLastFocus.focus();
}
// Trap Tab focus within the open modal for keyboard users.
modalBg.addEventListener('keydown',e=>{
  if(e.key!=='Tab')return;
  const f=modalBox.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]),select,textarea,[tabindex]:not([tabindex="-1"])');
  if(!f.length)return;
  const first=f[0],last=f[f.length-1];
  if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();}
  else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}
});
modalBg.addEventListener('click',e=>{if(e.target===modalBg)closeModal();});

function openInfoModal(id){
  const s=songs.find(x=>x.id===id);
  if(!s){toast('Get Info is only available for library songs');return;}
  openModal(`<h2>Get Info</h2>
    <div class="field"><label>Title</label><input id="f_title" value="${esc(s.title)}"></div>
    <div class="field"><label>Artist</label><input id="f_artist" value="${esc(s.artist)}"></div>
    <div class="field"><label>Album</label><input id="f_album" value="${esc(s.album)}"></div>
    <div class="field"><label>Genre</label><input id="f_genre" value="${esc(s.genre||'')}"></div>
    <div class="field"><label>Year</label><input id="f_year" value="${s.year||''}"></div>
    <div class="field"><label>Track</label><input id="f_track" value="${s.track||''}"></div>
    <div class="field"><label>Lyrics (LRC synced or plain text)</label>
      <p style="font-size:11px;opacity:.85;margin-bottom:4px">Standard LRC: <code>[00:05.30] Lyric line</code> · Enhanced: <code>[00:05.30] &lt;00:05.30&gt;Word &lt;00:06.00&gt;Word</code></p>
      <textarea id="f_lyrics" style="min-height:180px;font-family:monospace;font-size:12px">${esc(lyricsStore[id]||'')}</textarea></div>
    <button class="pill-btn accent" onclick="saveInfo('${id}')">Save</button>`);
}
function saveInfo(id){const s=songs.find(x=>x.id===id);
  if(!s){closeModal();return;}
  s.title=val('f_title');s.artist=val('f_artist');s.album=val('f_album');s.genre=val('f_genre');
  s.year=val('f_year');s.track=parseInt(val('f_track'))||s.track;
  lyricsWriteVersion[id]=(lyricsWriteVersion[id]||0)+1;
  lyricsFetchingIds.delete(id);lyricsFetchPromises.delete(id);
  const ly=val('f_lyrics');if(ly)lyricsStore[id]=ly;else delete lyricsStore[id];
  LS.set('music_player_lyrics',lyricsStore);saveSongs();closeModal();render(currentView);
  if(queue[currentIndex]===id){updateNowPlaying(s);}toast('Saved');}
function val(id){return document.getElementById(id).value;}

const EQ_PRESETS={Flat:[0,0,0,0,0,0,0,0,0,0],'Bass Boost':[8,7,6,4,1,0,0,0,0,0],'Treble Boost':[0,0,0,0,0,2,4,6,7,8],
  Rock:[5,4,3,1,-1,-1,1,3,4,5],Pop:[-1,2,4,4,2,0,-1,-1,1,2],Jazz:[4,3,1,2,-1,-1,0,1,3,4],
  Classical:[5,4,3,2,-1,-1,0,2,3,4],'Hip-Hop':[7,6,3,2,-1,-1,1,2,3,4],Electronic:[6,5,1,0,-2,2,1,2,5,6],Acoustic:[4,3,2,1,2,1,2,3,2,1]};
function applyPreset(name){eqSettings.preset=name;if(EQ_PRESETS[name]){eqSettings.bands=EQ_PRESETS[name].slice();applyEq();saveAll();openSettings(true);}}
function resetEq(){eqSettings.bands=new Array(10).fill(0);eqSettings.preset='Flat';applyEq();saveAll();openSettings(true);}
function setSpeed(v){prefs.playbackSpeed=+v;audioEls.forEach(el=>el.playbackRate=+v);saveAll();}
function setCrossfade(v){prefs.crossfade=+v;updateCrossfadePreview(prefs.crossfade);saveAll();}
function updateCrossfadePreview(v=prefs.crossfade||0){
  v=Math.max(0,Math.min(12,+v||0));
  const cfVal=document.getElementById('cfVal');
  const a=document.getElementById('cfTrackA');
  const b=document.getElementById('cfTrackB');
  const blend=document.getElementById('cfBlend');
  const label=document.getElementById('cfPreviewLabel');
  if(cfVal)cfVal.textContent=v;
  if(label)label.textContent=v?`${v}s crossfade`:'Gapless';
  if(!a||!b||!blend)return;
  const overlap=v?(v/12)*42:0;
  const aWidth=50+overlap/2;
  const bLeft=50-overlap/2;
  const blendWidth=v?Math.max(7,overlap):0.8;
  a.style.left='0%';
  a.style.width=aWidth+'%';
  b.style.left=bLeft+'%';
  b.style.width=aWidth+'%';
  blend.style.left=bLeft+'%';
  blend.style.width=blendWidth+'%';
  blend.classList.toggle('off',!v);
}

function openSettings(expandEq = false){
  vizMode=normalizeVizMode(vizMode);
  prefs.vizMode=vizMode;
  const sz=(JSON.stringify(songs).length/1024).toFixed(0);
  const presets=['Flat','Bass Boost','Treble Boost','Rock','Pop','Jazz','Classical','Hip-Hop','Electronic','Acoustic','Custom'];
  let bands='';eqSettings.bands.forEach((v,i)=>{bands+=`<div class="eq-band"><input type="range" class="eq-slider" min="-12" max="12" value="${v}" data-band="${i}"><span>${EQ_FREQS[i]<1000?EQ_FREQS[i]:EQ_FREQS[i]/1000+'k'}</span></div>`;});

  openModal(`<h2>Preferences</h2>
    <div class="row-flex"><span>Accent from album art</span><label class="switch"><input type="checkbox" id="set_accent" ${prefs.accentMode==='album'?'checked':''}><span class="slider-tg"></span></label></div>
    <div class="field"><label>Fixed accent color</label><input type="color" id="set_color" value="${prefs.fixedColor}"></div>
    <div class="field"><label>Visualizer Style</label><select id="set_viz">${VIZ_NAMES.map((n,i)=>`<option value="${i}" ${vizMode===i?'selected':''}>${vizLabel(i)}</option>`).join('')}</select></div>
    <div class="field"><label>Progress Bar Style</label><select id="set_prog_style">${PROGRESS_STYLES.map((n,i)=>`<option value="${i}" ${(+prefs.progressStyle||0)===i?'selected':''}>${n}</option>`).join('')}</select></div>
    <div class="field"><label>Visualizer Opacity: <span id="vo">${prefs.vizOpacity}</span>%</label><input type="range" min="0" max="100" value="${prefs.vizOpacity}" style="width:100%" id="set_vizop"></div>
    <div class="field"><label>Visualizer Sensitivity: <span id="vsens">${prefs.vizSensitivity}</span>%</label><input type="range" min="20" max="160" value="${prefs.vizSensitivity}" style="width:100%" id="set_vizsens"></div>
    <div class="field"><label>Window glass blur: <span id="glassBlurVal">${prefs.desktopGlassBlur}</span>px</label><input type="range" min="0" max="60" value="${prefs.desktopGlassBlur}" style="width:100%" id="set_glass_blur"></div>
    <div class="field"><label>Window transparency: <span id="glassOpacityVal">${prefs.desktopGlassOpacity}</span>%</label><input type="range" min="20" max="100" value="${prefs.desktopGlassOpacity}" style="width:100%" id="set_glass_opacity"></div>
    <div class="row-flex"><span>Show artwork in songs list</span><label class="switch"><input type="checkbox" id="set_art" ${prefs.showArt?'checked':''}><span class="slider-tg"></span></label></div>
    <div class="row-flex"><span>Infinite Playback <span style="opacity:.85;font-size:11px;display:block">Auto-play related songs when queue ends</span></span><label class="switch"><input type="checkbox" id="set_infinite" ${infinitePlay?'checked':''}><span class="slider-tg"></span></label></div>
    <div class="row-flex"><span>Sleep Timer</span><select id="set_sleep" style="width:auto"><option value="0">Off</option><option>15</option><option>30</option><option>45</option><option>60</option><option>90</option></select></div>
    
    <details style="margin-top:14px;border-top:1px solid rgba(255,255,255,0.1);padding-top:10px;" ${expandEq ? 'open' : ''}>
      <summary style="cursor:pointer;font-weight:600;font-size:14px;margin-bottom:10px;outline:none;user-select:none;color:var(--color-accent);">Equalizer & Playback</summary>
      <div class="row-flex" style="margin-top:8px"><span>Enable EQ</span><label class="switch"><input type="checkbox" id="eqEnable" ${eqSettings.enabled?'checked':''}><span class="slider-tg"></span></label></div>
      <div class="field"><label>Preset</label><select id="eqPreset">${presets.map(p=>`<option ${p===eqSettings.preset?'selected':''}>${p}</option>`).join('')}</select></div>
      <div class="eq-bands">${bands}</div>
      <button class="pill-btn" onclick="resetEq()">Reset to Flat</button>
      <div class="field" style="margin-top:16px"><label>Playback Speed</label><select id="speedSel" onchange="setSpeed(this.value)">
        ${[0.5,0.75,1,1.25,1.5,2].map(x=>`<option ${(prefs.playbackSpeed||1)==x?'selected':''} value="${x}">${x}x</option>`).join('')}</select></div>
      <div class="field"><label>Crossfade: <span id="cfVal">${prefs.crossfade||0}</span>s</label>
        <input type="range" min="0" max="12" value="${prefs.crossfade||0}" style="width:100%" oninput="setCrossfade(this.value)">
        <div class="cf-preview" id="cfPreview" aria-hidden="true">
          <div class="cf-stage">
            <div class="cf-track cf-a" id="cfTrackA"></div>
            <div class="cf-track cf-b" id="cfTrackB"></div>
            <div class="cf-blend" id="cfBlend"></div>
            <div class="cf-centerline"></div>
          </div>
          <div class="cf-labels"><span>Song A</span><strong id="cfPreviewLabel">Gapless</strong><span>Song B</span></div>
        </div>
      </div>
    </details>

    <hr style="border-color:rgba(255,255,255,0.1);margin:14px 0">
    <div style="opacity:.85;font-size:13px">Library: ${songs.length} songs · ~${sz} KB metadata</div>
    <div style="margin-top:12px; display:flex; gap:8px; flex-wrap:wrap;">
      <button class="pill-btn accent" onclick="openAbout()">About Wavely</button>
      <button class="pill-btn" onclick="exportLibrary()">Export JSON</button>
      <button class="pill-btn" onclick="clearLibrary()">Clear Library</button>
    </div>`);

  document.getElementById('set_accent').onchange=e=>{prefs.accentMode=e.target.checked?'album':'fixed';saveAll();if(prefs.accentMode==='fixed'){const c=hexRgb(prefs.fixedColor);applyColors(c,darken(c,0.6),c);}else if(currentSong())updateColorsFromArt(currentSong().art);};
  document.getElementById('set_color').oninput=e=>{prefs.fixedColor=e.target.value;saveAll();if(prefs.accentMode==='fixed'){const c=hexRgb(e.target.value);applyColors(c,darken(c,0.6),c);}};
  document.getElementById('set_viz').onchange=e=>{setVizMode(e.target.value);};
  document.getElementById('set_prog_style').onchange=e=>{setProgressBarStyle(e.target.value,{notify:false});};
  document.getElementById('set_vizop').oninput=e=>{prefs.vizOpacity=+e.target.value;document.getElementById('vo').textContent=e.target.value;vc.style.opacity=e.target.value/100;saveAll();};
  document.getElementById('set_vizsens').oninput=e=>{prefs.vizSensitivity=+e.target.value;document.getElementById('vsens').textContent=e.target.value;saveAll();};
  document.getElementById('set_glass_blur').oninput=e=>{prefs.desktopGlassBlur=+e.target.value;document.getElementById('glassBlurVal').textContent=e.target.value;applyDesktopGlass();saveAll();};
  document.getElementById('set_glass_opacity').oninput=e=>{prefs.desktopGlassOpacity=+e.target.value;document.getElementById('glassOpacityVal').textContent=e.target.value;applyDesktopGlass();saveAll();};
  document.getElementById('set_art').onchange=e=>{prefs.showArt=e.target.checked;saveAll();render(currentView);};
  document.getElementById('set_sleep').onchange=e=>setSleep(+e.target.value);
  document.getElementById('set_infinite').onchange=e=>{infinitePlay=e.target.checked;LS.set('music_player_infinite',infinitePlay);toast(infinitePlay?'Infinite playback on':'Infinite playback off');if(infinitePlay)maybeExtendQueue().then(preloadNextSong);else preloadNextSong();};

  document.getElementById('eqEnable').onchange=e=>{eqSettings.enabled=e.target.checked;applyEq();saveAll();};
  document.querySelectorAll('.eq-slider').forEach(sl=>sl.oninput=()=>{eqSettings.bands[+sl.dataset.band]=+sl.value;eqSettings.preset='Custom';applyEq();saveAll();});
  document.getElementById('eqPreset').onchange=e=>applyPreset(e.target.value);
  updateCrossfadePreview();
}
function exportLibrary(){download('library.json',new Blob([JSON.stringify({songs,playlists,playCounts,ratings,loves,playlistSongStore})],{type:'application/json'}));}
function clearLibrary(){if(!confirm('Clear entire library?'))return;songs=[];playlists=[];queue=[];playCounts={};ratings={};loves={};history=[];historyDirty=true;
  currentIndex=-1;
  // Keys saveAll() does not cover, which otherwise survived a "clear" and kept
  // resurrecting metadata for songs that no longer exist.
  lyricsStore={};LS.set('music_player_lyrics',lyricsStore);
  Object.keys(historySongCache).forEach(k=>delete historySongCache[k]);
  try{localStorage.removeItem('music_player_now_playing');}catch(e){}
  playlistSongStore={};savePlaylistSongStore();saveSongs();savePlaylists();
  // saveAllImmediate, not saveAll: saveAll debounces by 2s and the reload below
  // would discard it, leaving the cleared history/counts/queue on disk.
  saveAllImmediate();
  indexedDB.deleteDatabase('music_player_db');location.reload();}

function openHelp(){
  openModal(`<h2>Keyboard Shortcuts</h2><div style="font-size:13.5px;line-height:2">
  <b>Space</b> Play/Pause<br><b>Ctrl ←/→</b> Prev/Next<br><b>Ctrl ↑/↓</b> Volume<br>
  <b>Ctrl+L</b> Lyrics<br><b>Ctrl+U</b> Shuffle<br><b>Ctrl+R</b> Repeat<br>
  <b>Ctrl+F</b> Search<br><b>Ctrl+M</b> Mini Player<br><b>Ctrl+E</b> Equalizer<br>
  <b>Ctrl+,</b> Settings<br><b>L</b> Love song<br><b>F</b> Fullscreen Lyrics<br>
  <b>V</b> Next visualizer<br><b>Shift+V</b> Previous visualizer<br>
  <b>B</b> Next progress style<br><b>Shift+B</b> Previous progress style<br>
  <b>Right-click song</b> Add to playlist or create playlist</div>`);
}
function openAbout(){
  openModal(`<h2>About Wavely</h2><div style="font-size:13.5px;line-height:1.6">
  <b>Wavely Web Player</b><br>
  A modern, high-fidelity web music player clone featuring a glassmorphic user interface.<br><br>
  <b>Features:</b><br>
  • Online search & streaming via JioSaavn API<br>
  • Interactive audio visualizers<br>
  • Rich synchronized lyrics display<br>
  • Advanced 10-band equalizer<br>
  • Support for importing local MP3/FLAC files<br><br>
  <b>Credits:</b><br>
  • JioSaavn API support: Sumit Kolhe<br>
  • Design & development assistance: OpenAI Codex, Claude Opus
  </div>`);
}
function openAddToPlaylistModal(pid){
  let h=`<h2>Add Music</h2><div style="max-height:50vh;overflow-y:auto">`;
  songs.forEach(s=>h+=`<div class="q-item" onclick="addToPlaylist('${pid}','${s.id}')"><img loading="lazy" decoding="async" src="${s.art}" alt="Track artwork"><div>${esc(s.title)} — ${esc(s.artist)}</div></div>`);
  h+=`</div>`;openModal(h);
}
function openSongPlaylistModal(id){
  const s=getSongById(id);
  if(!s){toast('No song selected');return;}
  let h=`<h2>Add to Playlist</h2>
    <div class="q-item" style="cursor:default"><img src="${s.art}" alt="Track artwork"><div><b>${esc(s.title)}</b><div style="opacity:.85;font-size:12px">${esc(s.artist)}</div></div></div>
    <div style="max-height:50vh;overflow-y:auto;margin-top:10px">`;
  allPlaylistCards().filter(p=>!p.builtin||p.id==='liked').forEach(p=>{
    const has=playlistSongs(p).some(x=>x.id===id);
    h+=`<div class="q-item" onclick="addToPlaylist('${p.id}','${id}');closeModal()"><img src="${playlistCover(p)}" alt="Playlist cover artwork"><div>${p.builtin?'♥ ':''}${esc(p.name)}${has?' ✓':''}<div style="opacity:.85;font-size:11px">${playlistSongs(p).length} songs</div></div></div>`;
  });
  h+=`</div><button class="pill-btn accent" onclick="createPlaylistFromPrompt('${id}');closeModal()">+ New Playlist</button>`;
  openModal(h);
}

//=================== LYRICS ENGINE ===================
let parsedLyrics=[];
let lyricsMode='none'; // 'none','plain','synced','word'
let lastActiveIdx=-1;

async function ensureLyricsLoaded(song,{force=false,notify=false}={}){
  if(!song||!song.id||!song.title)return null;
  if(force){
    lyricsWriteVersion[song.id]=(lyricsWriteVersion[song.id]||0)+1;
    delete lyricsStore[song.id];
    lyricsFetchPromises.delete(song.id);
    lyricsFetchingIds.delete(song.id);
    lyricsFetchMisses.delete(song.id); // manual retry always re-searches
  }else if(lyricsStore[song.id]){
    if(queue[currentIndex]===song.id){
      loadLyricsView(song.id);lastActiveIdx=-1;syncLyrics();
    }
    return lyricsStore[song.id];
  }else if(lyricsFetchingIds.has(song.id)){
    const pending=lyricsFetchPromises.get(song.id);
    if(pending)return pending;
    lyricsFetchingIds.delete(song.id);
  }

  const loadVersion=lyricsWriteVersion[song.id]||0;
  // Mark as fetching BEFORE rendering so the view shows "Fetching lyrics…"
  // instead of briefly flashing "No lyrics available".
  lyricsFetchingIds.add(song.id);
  if(queue[currentIndex]===song.id)loadLyricsView(song.id);
  if(notify)toast('Fetching lyrics...');

  let result=null, failed=false;
  try{
    result=await fetchLyricsOnline(song);
  }catch(e){
    failed=true;
    console.warn('[Lyrics]',e);
  }

  if((lyricsWriteVersion[song.id]||0)===loadVersion)lyricsFetchingIds.delete(song.id);
  if(queue[currentIndex]===song.id&&(lyricsWriteVersion[song.id]||0)===loadVersion){
    loadLyricsView(song.id);lastActiveIdx=-1;syncLyrics();
  }
  if(notify&&(lyricsWriteVersion[song.id]||0)===loadVersion)toast(failed?'Could not fetch lyrics':(result?'Lyrics loaded':'No lyrics found for this song'));
  return result;
}
function retrySaavnLyrics(id){
  const song=getSongById(id);
  if(!song){toast('Song not found');return;}
  ensureLyricsLoaded(song,{force:true,notify:true});
}

function parseLRC(raw){
  // Supports:  [mm:ss.xx] line   (standard LRC)
  //            [mm:ss.xx] <mm:ss.xx> word <mm:ss.xx> word  (enhanced / word-level LRC)
  //            Multiple tags per line  [00:01.00][00:15.00] text
  //            Metadata lines like [ti:Title] are skipped
  const result=[];
  if(!raw)return result;
  const lines=raw.split(/\r?\n/);
  // Fraction is optional as a UNIT with its separator, so plain [01:23] tags
  // (no centiseconds) still parse as timed lines.
  const tsRe=/\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
  const metaRe=/^\[[a-zA-Z]{2,}:/;
  const wordRe=/<(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?>/g;

  lines.forEach(line=>{
    line=line.trim();
    if(!line)return;
    if(metaRe.test(line))return; // skip [ti:...] [ar:...] etc.

    // Collect all timestamps on this line
    const timestamps=[];
    let m;tsRe.lastIndex=0;
    while((m=tsRe.exec(line))!==null){
      timestamps.push(parseTS(m[1],m[2],m[3]));
    }
    // Strip all [mm:ss.xx] from the line to get the text
    const text=line.replace(/\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/g,'').trim();
    if(!text&&!timestamps.length)return;

    // Parse word-level timestamps  <mm:ss.xx>
    // A tag normally marks where the FOLLOWING word starts. A tag with no word
    // after it (either at end of line, or immediately before another tag) is an
    // END marker for the word just read — that's how sources with real word
    // ends encode them. Holding each tag as `pending` until a word claims it
    // lets both meanings fall out of one pass.
    let words=null,lineEnd=null;
    if(wordRe.test(text)){
      words=[];wordRe.lastIndex=0;
      const parts=text.split(/(<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>)/);
      let wt=timestamps[0]||0,pending=null;
      parts.forEach(part=>{
        const wm=part.match(/^<(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?>$/);
        if(wm){
          // Two tags in a row: the first one closed the previous word.
          if(pending!=null&&words.length)words[words.length-1].end=pending;
          pending=parseTS(wm[1],wm[2],wm[3]);
        }else if(part.trim()){
          if(pending!=null){wt=pending;pending=null;}
          words.push({t:wt,text:part.trim(),end:null});
        }
      });
      // A trailing tag closes the last word and bounds the line.
      if(pending!=null){
        if(words.length&&words[words.length-1].end==null)words[words.length-1].end=pending;
        lineEnd=pending;
      }
    }

    if(timestamps.length){
      // One entry per timestamp (for repeated lines)
      timestamps.forEach(t=>{
        result.push({t,text:words?words.map(w=>w.text).join(' '):text,words,end:lineEnd});
      });
    }else if(text){
      result.push({t:null,text,words:null,end:null});
    }
  });

  // Sort by timestamp, keeping untimed lines in their original relative order
  result.sort((a,b)=>{
    if(a.t===null&&b.t===null)return 0;
    if(a.t===null)return 1;
    if(b.t===null)return -1;
    return a.t-b.t;
  });
  return result;
}
// Fraction scale follows digit count: .5 = 0.5s (deciseconds), .50 = 0.50s, .500 = 500ms.
function parseTS(mm,ss,xx){ if(xx==null)return (+mm)*60+(+ss); const n=parseInt(xx,10)||0; return (+mm)*60+(+ss)+n/Math.pow(10,Math.min(3,String(xx).length)); }

// Bounds on how long a single word's wipe may run.
const WORD_MIN_SEC=0.15;      // floor, so a zero-length word still animates
const WORD_MAX_SEC=10;        // sanity cap on a source-provided end
const WORD_GUESS_MAX_SEC=4;   // tighter cap when the end had to be inferred
// Roughly how long a word takes to sing, used only when the source gives no
// end time. Longer words take longer; the base covers the attack on very short
// ones ("I", "a") so they don't blink past.
const WORD_EST_BASE_SEC=0.12;
const WORD_EST_PER_CHAR_SEC=0.085;
function estimateWordDur(text){
  return Math.min(WORD_GUESS_MAX_SEC,
    WORD_EST_BASE_SEC+String(text||'').trim().length*WORD_EST_PER_CHAR_SEC);
}
// When does word `wi` of line `l` stop being sung? Shared by the DOM renderer
// and the video exporter so the two can never drift out of agreement.
function resolveWordSpan(l,wi,nextLineT){
  const w=l.words[wi];
  const nextT=(l.words[wi+1]&&l.words[wi+1].t!=null)?l.words[wi+1].t:null;
  const lineEnd=(l.end!=null&&l.end>l.t)?l.end:null;
  const measured=w.end!=null&&w.end>w.t;
  let we;
  if(measured){
    we=w.end; // the source told us when the word stops; trust it
  }else{
    // The next word's onset is only an upper BOUND, not the end — using it
    // directly stretches the word across the pause that follows it.
    const bound=nextT!=null?nextT:(lineEnd!=null?lineEnd:nextLineT);
    we=Math.min(bound,w.t+estimateWordDur(w.text));
  }
  const dur=Math.min(measured?WORD_MAX_SEC:WORD_GUESS_MAX_SEC,
                     Math.max(WORD_MIN_SEC,we-w.t));
  return {t:w.t,end:w.t+dur,dur};
}

function loadLyricsView(id){
  const raw=lyricsStore[id];
  const scroll=document.getElementById('lyricsScroll');
  parsedLyrics=[];lastActiveIdx=-1;
  document.getElementById('miniLyric').textContent='';

  const lv=document.getElementById('lyricsView');
  if(!raw||!raw.trim()){
    lyricsMode='none';
    let emptyHtml;
    if(lyricsFetchingIds.has(id)){
      // While a fetch is in flight, keep the normal layout (spinner on the side).
      lv&&lv.classList.remove('no-lyrics');
      // Lyrics are being fetched online (Unison / Better Lyrics)
      emptyHtml=`<div style="text-align:center;padding-top:20vh">
        <div style="font-size:42px;animation:spin 1s linear infinite;display:inline-block">⏳</div>
        <p style="opacity:.85;font-size:18px;margin-top:16px">Fetching lyrics…</p></div>`;
    }else{
      // No lyrics found: show ONLY the cover, centered symmetrically.
      lv&&lv.classList.add('no-lyrics');
      const sng=getSongById(id);
      const retryBtn=(sng&&sng.title)?`<button class="pill-btn" onclick="retrySaavnLyrics('${id}')">🔄 Search Online</button>`:'';
      emptyHtml=`<div style="text-align:center;padding-top:20vh">
        <p style="opacity:.85;font-size:18px;margin-bottom:18px">No lyrics available</p>
        <div style="display:flex;gap:10px;justify-content:center">
          <button class="pill-btn accent" onclick="openLyricsEditor()">Add Lyrics</button>${retryBtn}</div></div>`;
    }
    scroll.innerHTML=emptyHtml;
    return;
  }

  lv&&lv.classList.remove('no-lyrics');
  parsedLyrics=parseLRC(raw);

  // Determine mode
  const timedCount=parsedLyrics.filter(l=>l.t!==null).length;
  const hasWords=parsedLyrics.some(l=>l.words&&l.words.length>1);
  if(timedCount===0){
    lyricsMode='plain';
  }else if(hasWords){
    lyricsMode='word';
  }else{
    lyricsMode='synced';
  }

  let html='<div id="lyricsFlow">';
  if(lyricsMode!=='plain')html+=`<div class="lyr-badge">${lyricsMode==='word'?'Word-synced':'Synced'} Lyrics</div>`;
  else html+=`<div class="lyr-badge">Plain Lyrics</div>`;

  parsedLyrics.forEach((l,i)=>{
    // Instrumental-gap dots: three dots that light up as a long gap elapses.
    if(lyricsMode!=='plain'&&l.t!=null){
      const prevT=i===0?0:(parsedLyrics[i-1].t!=null?parsedLyrics[i-1].t:null);
      if(prevT!=null){
        const gap=l.t-prevT;
        if((i===0&&l.t>=5)||(i>0&&gap>=8)){
          const start=i===0?0.5:prevT+Math.min(4,gap-3);
          html+=`<div class="lyr-gapdots" data-for="${i}" data-start="${start.toFixed(2)}" data-end="${l.t}"><span></span><span></span><span></span></div>`;
        }
      }
    }
    if(lyricsMode==='plain'){
      html+=`<div class="lyr-line plain" data-i="${i}">${esc(l.text)}</div>`;
    }else if(lyricsMode==='word'&&l.words){
      const nextLineT=(parsedLyrics[i+1]&&parsedLyrics[i+1].t!=null)?parsedLyrics[i+1].t:(l.t+4);
      const wordsHTML=l.words.map((w,wi)=>{
        // --wdur comes from the same span as data-we, so the held/tremble
        // animation agrees with the wipe about how long the word lasts.
        const sp=resolveWordSpan(l,wi,nextLineT);
        return `<span class="lyr-word${sp.dur>=1.4?' held':''}" data-wi="${wi}" data-wt="${sp.t}" data-we="${sp.end.toFixed(3)}" data-content="${esc(w.text)}" style="--wdur:${sp.dur.toFixed(2)}s">${esc(w.text)} </span>`;
      }).join('');
      html+=`<div class="lyr-line has-words" data-i="${i}" data-t="${l.t}" onclick="audio.currentTime=${l.t}">${wordsHTML}</div>`;
    }else{
      html+=`<div class="lyr-line" data-i="${i}" data-t="${l.t!=null?l.t:''}" onclick="${l.t!=null?'audio.currentTime='+l.t:''}">${esc(l.text)}</div>`;
    }
  });
  html+='</div>';
  scroll.innerHTML=html;
  scroll.classList.toggle('flow',lyricsMode!=='plain');
  // Freshly-built lines have no prior state to ease from: let the first
  // highlight pass land instantly, then animate from there.
  scroll.classList.add('lyr-no-anim');
  requestAnimationFrame(()=>{
    fitLyricsText({force:true});
    requestAnimationFrame(()=>scroll.classList.remove('lyr-no-anim'));
  });
}

function fitLyricsText({force=false}={}){
  const scroll=document.getElementById('lyricsScroll');
  if(!scroll)return;
  const maxWidth=Math.max(120,scroll.clientWidth-4);
  const lines=[...scroll.querySelectorAll('.lyr-line')];
  if(!lines.length)return;
  if(!force&&lines.every(el=>el.dataset.fitReady==='1'))return;

  let globalScale=1;
  scroll.style.setProperty('--lyrics-scale','1');
  const states=lines.map(el=>({
    el,
    active:el.classList.contains('active'),
    near:el.classList.contains('near'),
    previous:el.classList.contains('previous'),
    upcoming:el.classList.contains('upcoming')
  }));
  const measurer=document.createElement('div');
  measurer.style.cssText='position:absolute;left:-10000px;top:-10000px;visibility:hidden;white-space:nowrap;pointer-events:none;';
  document.body.appendChild(measurer);
  const activeScale=parseFloat(getComputedStyle(scroll).getPropertyValue('--lyrics-active-scale'))||1;

  lines.forEach(el=>{
    const text=(el.textContent||'').trim();
    if(!text)return;
    el.classList.remove('active','near','previous','upcoming');
    const len=text.length;
    if(len>54)globalScale=Math.min(globalScale,0.94);
    if(len>72)globalScale=Math.min(globalScale,0.88);
    if(len>92)globalScale=Math.min(globalScale,0.8);

    const cs=getComputedStyle(el);
    measurer.style.fontFamily=cs.fontFamily;
    measurer.style.fontSize=cs.fontSize;
    measurer.style.fontWeight=cs.fontWeight;
    measurer.style.letterSpacing=cs.letterSpacing;
    measurer.textContent=text;
    let naturalWidth=measurer.getBoundingClientRect().width;
    if(!el.classList.contains('plain')){
      measurer.style.fontSize=(parseFloat(cs.fontSize)*activeScale)+'px';
      measurer.style.fontWeight='780';
      naturalWidth=Math.max(naturalWidth,measurer.getBoundingClientRect().width);
    }
    if(naturalWidth>maxWidth)globalScale=Math.min(globalScale,Math.max(0.62,maxWidth/naturalWidth));
  });
  measurer.remove();

  scroll.style.setProperty('--lyrics-scale',globalScale.toFixed(2));
  // Restore inside the measuring frame, before the browser can paint the
  // stripped state — and suppress transitions across the strip/restore so a
  // resize or font change doesn't read as a fade of every line at once.
  scroll.classList.add('lyr-no-anim');
  states.forEach(({el,active,near,previous,upcoming})=>{
    el.classList.remove('active','near','previous','upcoming');
    if(active)el.classList.add('active');
    else if(previous)el.classList.add('previous');
    else if(upcoming)el.classList.add('upcoming');
    else if(near)el.classList.add('near');
    el.dataset.fitReady='1';
  });
  // Force style flush so the restored values are the transition's start point,
  // then re-enable animation on the next frame.
  void scroll.offsetHeight;
  requestAnimationFrame(()=>scroll.classList.remove('lyr-no-anim'));
}

// Assign each line's state class, touching ONLY the lines whose state actually
// changed. The previous version cleared and re-added classes on every line each
// beat: for a line whose state was unchanged that restarted its transition from
// its own current computed value, so a fade that was 60% done snapped back and
// replayed. That churn — not the CSS timings — was the visible stutter.
const LYR_ENTER_MS=780;
function applyLyricStates(container,active){
  const lines=container.querySelectorAll('.lyr-line');
  lines.forEach((el,i)=>{
    let want='';
    if(i===active)want='active';
    else if(active>=0&&i<active)want='done';        // sung lines fade away
    else if(active>=0&&i===active+1)want='upcoming';
    else if(active<0&&i===0)want='upcoming';
    else if(active>=0&&i===active+2)want='near';
    // Normalise first: on a fresh DOM dataset.lyrState is undefined, and
    // undefined !== '' would fall through for every off-window line — giving
    // each one a compositor layer and a timer on the very first pass.
    const prev=el.dataset.lyrState||'';
    if(prev===want)return;                          // unchanged: leave it alone
    el.dataset.lyrState=want;
    if(prev)el.classList.remove(prev);
    if(want)el.classList.add(want);
    // The rise-into-place entrance belongs to a genuinely new active line only.
    el.classList.toggle('enter',want==='active');
    // Promote only the line that is actually moving, for the length of its
    // transition. A blanket CSS will-change would hold a compositor layer for
    // every already-sung line in the song.
    el.style.willChange='opacity,transform,filter';
    clearTimeout(el._lyrWC);
    el._lyrWC=setTimeout(()=>{el.style.willChange='';},LYR_ENTER_MS);
  });
}
function highlightLyricsContainer(scrollId,viewId,active,t){
  const container=document.getElementById(scrollId);
  if(!container)return;
  const shown=document.getElementById(viewId)&&document.getElementById(viewId).classList.contains('show');
  applyLyricStates(container,active);
  if(shown){
    const flow=container.querySelector('#lyricsFlow');
    if(flow&&container.classList.contains('flow')){
      // Anchored flow: slide the whole lyric column so the active line sits
      // at a fixed spot (~35% down), instead of scrollbar-based centering.
      // Kept fractional — rounding to whole pixels quantised each slide and
      // made short line-to-line moves land visibly off-beat.
      const el=active>=0?container.querySelector(`.lyr-line[data-i="${active}"]`):container.querySelector('.lyr-line');
      if(el)flow.style.transform='translate3d(0,'+(container.clientHeight*0.35-el.offsetTop).toFixed(2)+'px,0)';
    }else if(active>=0){
      const el=container.querySelector(`.lyr-line[data-i="${active}"]`);
      if(el){
        const top=el.offsetTop-(container.clientHeight-el.offsetHeight)/2;
        container.scrollTo({top:Math.max(0,top),behavior:'smooth'});
      }
    }
  }
  if(lyricsMode==='word'&&active>=0){
    // Past lines keep every word "sung" (bright); only future lines reset.
    // Both bulk paths also maintain dataset.wp, which is updateWordWipe's
    // skip-cache — leaving it stale would make a seek back onto this line
    // skip the write that resets the fill.
    container.querySelectorAll('.lyr-line.has-words').forEach(line=>{
      const i=parseInt(line.dataset.i,10);
      if(i===active){line.dataset.ws='';updateWordWipe(line,t);}
      else if(i<active){
        if(line.dataset.ws!=='1'){line.dataset.ws='1';
          line.querySelectorAll('.lyr-word').forEach(w=>{w.dataset.wp='1.000';w.style.setProperty('--wp','1');w.classList.add('sung');w.classList.remove('cur');});}
      }else if(line.dataset.ws!=='0'){line.dataset.ws='0';
        line.querySelectorAll('.lyr-word').forEach(w=>{delete w.dataset.wp;w.style.removeProperty('--wp');w.classList.remove('sung','cur');});}
    });
  }
}
// Apple-Music-style per-word gradient wipe: fill each word 0..1 across its
// own [start,end] span so the bright edge sweeps in time with the vocal.
// Writes are skipped when a word's fill is unchanged since the last frame:
// --wp feeds a background-clip:text gradient, so every set() repainted the
// glyphs of that word even when the value was identical (words already fully
// sung, or not yet started, which is most of the line most of the time).
function updateWordWipe(lineEl,t){
  lineEl.querySelectorAll('.lyr-word').forEach(w=>{
    const ws=parseFloat(w.dataset.wt), we=parseFloat(w.dataset.we);
    let wp;
    if(t<=ws)wp=0;
    else if(!isFinite(we)||we<=ws||t>=we)wp=1;
    else wp=(t-ws)/(we-ws);
    const s=wp.toFixed(3);
    if(w.dataset.wp===s)return;
    w.dataset.wp=s;
    w.style.setProperty('--wp',s);
    w.classList.toggle('sung',wp>=1);
    w.classList.toggle('cur',wp>0&&wp<1);
  });
}

// Per-song lyric sync offsets (seconds; positive = lyrics appear EARLIER).
// Persisted; tweaked via the ±0.25s nudge buttons in the lyrics view.
let lyricsOffsetStore=LS.get('music_player_lyrics_offset',{});
// Two corrections apply, and they pull in OPPOSITE directions — keeping them
// separate is what makes the highlight land on the beat on any output device:
//  - visual lead: a state change needs a moment to become legible, so starting
//    it slightly early puts the perceived hit on the beat (lyrics EARLIER).
//  - output latency: what you HEAR now left the element some time ago, so the
//    audible position is currentTime - latency (lyrics LATER).
// The old code folded both into one hardcoded +0.12, which happens to be about
// right for wired desktop output but is badly wrong on Bluetooth, where real
// latency runs 150-300ms and the net correction should go NEGATIVE.
const LYRICS_VISUAL_LEAD=0.12;
const LYRICS_MAX_LATENCY=0.4;   // some drivers report nonsense; refuse to trust it
function audioOutputLatency(){
  if(!actx)return 0;
  const o=Number(actx.outputLatency)||0, b=Number(actx.baseLatency)||0;
  const l=o+b;
  return l>0&&l<LYRICS_MAX_LATENCY?l:0;
}
// live=false for the offline video exporter: a muxed file has no output latency
// to compensate, so applying this device's would skew every exported frame.
function currentLyricsOffset(live){
  const sid=queue[currentIndex];
  const lat=live===false?0:audioOutputLatency();
  return LYRICS_VISUAL_LEAD-lat+((sid&&lyricsOffsetStore[sid])||0);
}

// ---- Smooth media clock -------------------------------------------------
// audio.currentTime does not advance continuously: it is republished once per
// decoded audio block (tens of ms in Chrome, up to ~250ms in Firefox). Read
// per frame it is a staircase, so the word wipe crawls then lurches, and a
// line change can land a whole step late. Interpolate with performance.now()
// between real samples and re-anchor whenever the element reports a new one.
const MC_MAX_LEAD=0.30;    // never extrapolate further than one coarse tick
const MC_RESYNC=0.25;      // past this, treat as a seek and snap rather than ease
let mcEst=0, mcLastRaw=-1, mcLastWall=0, mcEl=null;
function smoothAudioTime(){
  const raw=audio.currentTime||0, now=performance.now(), rate=audio.playbackRate||1;
  // `audio` is reassigned when a crossfade promotes the incoming element, so an
  // anchor from the outgoing one is meaningless — snap instead of easing across.
  const swapped=mcEl!==audio;
  if(swapped)mcEl=audio;
  // Paused/seeking/first-call/swap: the element's own value is authoritative.
  if(swapped||audio.paused||audio.seeking||!isFinite(raw)||!mcLastWall){
    mcEst=raw;mcLastRaw=raw;mcLastWall=now;return raw;
  }
  const dt=Math.max(0,Math.min(0.25,(now-mcLastWall)/1000));  // cap across tab-blur
  mcLastWall=now;
  if(raw!==mcLastRaw){
    mcLastRaw=raw;
    if(Math.abs(raw-mcEst)>MC_RESYNC)mcEst=raw;   // seek or track change
  }
  if(mcEst<raw)mcEst=raw;                          // never trail the element
  // Advance, then clamp to the lead budget, so a stalled or slow-reporting
  // element makes the clock hold rather than run away. Clamping after the add
  // (rather than gating before it) is what keeps the bound exact — testing the
  // budget first still lets one frame of overshoot through on every tick.
  mcEst=Math.min(mcEst+dt*rate,raw+MC_MAX_LEAD);
  return mcEst;
}
function nudgeLyricsOffset(delta){
  const sid=queue[currentIndex];
  if(!sid)return;
  const v=Math.round((((lyricsOffsetStore[sid]||0)+delta))*100)/100;
  if(v===0)delete lyricsOffsetStore[sid];else lyricsOffsetStore[sid]=v;
  LS.set('music_player_lyrics_offset',lyricsOffsetStore);
  lastActiveIdx=-1;syncLyrics();
  toast('Lyrics offset: '+(v>0?'+':'')+v.toFixed(2)+'s'+(v===0?' (default)':v>0?' (earlier)':' (later)'));
}

function syncLyrics(){
  if(!parsedLyrics.length||lyricsMode==='none'||lyricsMode==='plain')return;
  const t=smoothAudioTime()+currentLyricsOffset();
  // Find the current active line using binary search (O(log n) instead of O(n))
  let lo=0, hi=parsedLyrics.length-1, active=-1;
  while(lo<=hi){
    const mid=(lo+hi)>>>1;
    if(parsedLyrics[mid].t!==null&&parsedLyrics[mid].t<=t){active=mid;lo=mid+1;}
    else{hi=mid-1;}
  }

  const changed=active!==lastActiveIdx;
  if(changed)lastActiveIdx=active;

  // Update line highlight + scroll only when active line changes
  if(changed){
    highlightLyricsContainer('lyricsScroll','lyricsView',active,t);
  }else if(lyricsMode==='word'&&active>=0){
    // Word-level karaoke needs per-frame updates within the active line
    const lineEl=document.querySelector(`#lyricsScroll .lyr-line[data-i="${active}"]`);
    if(lineEl)updateWordWipe(lineEl,t);
  }

  // Instrumental-gap dots progress (per-frame during gaps)
  updateGapDots(document.getElementById('lyricsScroll'),active,t);

  // Mini lyric ticker in player bar
  if(active>=0)document.getElementById('miniLyric').textContent=parsedLyrics[active].text;
}

// Show three dots during long instrumental gaps; they light up one by one as
// the gap elapses, then hide just before the next line lands.
function updateGapDots(container,active,t){
  if(!container)return;
  container.querySelectorAll('.lyr-gapdots').forEach(d=>{
    const i=+d.dataset.for,start=+d.dataset.start,end=+d.dataset.end;
    const show=(active===i-1)&&t>=start&&t<end-0.2;
    if(d.classList.contains('show')!==show)d.classList.toggle('show',show);
    if(show){
      const p=(t-start)/(end-start);
      d.querySelectorAll('span').forEach((s,k)=>s.classList.toggle('on',p>=(k+0.7)/3.2));
    }
  });
}

function openLyricsEditor(){
  const sid=queue[currentIndex];
  if(!sid){toast('No song playing');return;}
  const s=getSongById(sid);
  const existing=lyricsStore[sid]||'';
  openModal(`<h2>Edit Lyrics — ${esc(s?.title||'')}</h2>
    <p style="font-size:12px;opacity:.85;margin-bottom:8px">
      Paste LRC format for synced lyrics (e.g. <code>[00:05.30] First line</code>)
      or plain text. Enhanced LRC with word timestamps also supported:<br>
      <code>[00:05.30] &lt;00:05.30&gt;Hello &lt;00:06.00&gt;world</code>
    </p>
    <div class="field"><textarea id="f_lyrics_edit" style="min-height:280px;font-family:monospace;font-size:12px">${esc(existing)}</textarea></div>
    <div style="display:flex;gap:10px">
      <button class="pill-btn accent" onclick="saveLyricsFromEditor('${sid}')">Save</button>
      <button class="pill-btn" onclick="clearLyrics('${sid}')">Clear Lyrics</button>
    </div>`);
}
function saveLyricsFromEditor(sid){
  const text=document.getElementById('f_lyrics_edit').value;
  lyricsWriteVersion[sid]=(lyricsWriteVersion[sid]||0)+1;
  lyricsFetchingIds.delete(sid);lyricsFetchPromises.delete(sid);
  if(text.trim()){lyricsStore[sid]=text;}else{delete lyricsStore[sid];}
  LS.set('music_player_lyrics',lyricsStore);
  closeModal();loadLyricsView(sid);toast('Lyrics saved');
}
function clearLyrics(sid){
  lyricsWriteVersion[sid]=(lyricsWriteVersion[sid]||0)+1;
  lyricsFetchingIds.delete(sid);lyricsFetchPromises.delete(sid);
  delete lyricsStore[sid];LS.set('music_player_lyrics',lyricsStore);
  closeModal();loadLyricsView(sid);toast('Lyrics cleared');
}

function toggleLyrics(){
  const lv=document.getElementById('lyricsView');
  if(lv.classList.contains('show')){
    lv.classList.remove('show');
    lv.classList.remove('controls-hidden');
    // Leave adjust mode on close; the saved offsets persist, the tool state doesn't.
    if(lyrAdjustMode)setLyricsAdjust(false);
    document.body.style.cursor='default';
    clearTimeout(lyricsControlsTimeout);
    stopLyricsViz();
    stopLyricsSync();
    return;
  }
  const s=currentSong();if(!s){toast('Nothing playing');return;}
  document.getElementById('lyricsCoverArt').src=s.art;
  document.getElementById('lyricsBg').style.backgroundImage=`url(${s.art})`;
  const lyrTitle=document.getElementById('lyrTitle');if(lyrTitle)lyrTitle.textContent=s.title;
  const lyrArtist=document.getElementById('lyrArtist');if(lyrArtist)lyrArtist.textContent=s.artist;
  // Sync the cover's spin state with current play state
  const lyrPlay=document.getElementById('lyrPlay');if(lyrPlay)lyrPlay.innerHTML=isPlaying?SVG_PAUSE:SVG_PLAY;
  const lyrBarArt=document.getElementById('lyrBarArt');if(lyrBarArt)lyrBarArt.src=s.art;
  // Sync shuffle/repeat active state in fullscreen bar
  const lyrShuf=document.getElementById('lyrShuffle');if(lyrShuf){lyrShuf.classList.toggle('active',shuffle);lyrShuf.setAttribute('aria-pressed',shuffle?'true':'false');}
  const lyrRep=document.getElementById('lyrRepeat');if(lyrRep){lyrRep.classList.toggle('active',repeat!=='off');lyrRep.setAttribute('aria-pressed',repeat!=='off'?'true':'false');lyrRep.innerHTML=repeat==='one'?SVG_REPEAT_ONE:SVG_REPEAT;}
  // Sync heart state
  const lyrBarHeart=document.getElementById('lyrBarHeart');if(lyrBarHeart&&s.id){const loved=!!loves[s.id];lyrBarHeart.setAttribute('aria-pressed',loved?'true':'false');}
  // Sync progress bar
  if(audio.duration){
    const pct=(audio.currentTime||0)/audio.duration*100;
    const lyrFill=document.getElementById('lyrProgressFill');if(lyrFill)lyrFill.style.width=pct+'%';
    const lyrCur=document.getElementById('lyrCurTime');if(lyrCur)lyrCur.textContent=fmt(audio.currentTime);
    const lyrDur=document.getElementById('lyrDurTime');if(lyrDur)lyrDur.textContent=fmt(audio.duration);
  }
  lv.classList.add('show');
  // When lyrics are already cached, ensureLyricsLoaded renders the view itself —
  // calling loadLyricsView here too would do the full rebuild twice per open.
  if(!lyricsStore[s.id])loadLyricsView(s.id);
  ensureLyricsLoaded(s);
  lastActiveIdx=-1;syncLyrics();
  applyLyricsToggles();
  if(prefs.lyrViz)startLyricsViz();
  startLyricsSync();
  resetLyricsControlsTimeout();
}
document.getElementById('lyricsClose').onclick=toggleLyrics;

// Lyrics view: blur + visualizer toggle state (persisted)
prefs.lyrBlur = prefs.lyrBlur!==false;   // blur on by default
prefs.lyrViz  = prefs.lyrViz!==false;    // viz on by default
function applyLyricsToggles(){
  const lv=document.getElementById('lyricsView');
  lv.classList.toggle('lyr-blur-off', !prefs.lyrBlur);
  lv.classList.toggle('lyr-viz-off',  !prefs.lyrViz);
  lv.classList.toggle('lyr-center',   (prefs.lyrLayout|0)===1);
  lv.classList.toggle('lyr-coveronly',(prefs.lyrLayout|0)===2);
  const b=document.getElementById('lyrBlurBtn');if(b)b.classList.toggle('off', !prefs.lyrBlur);
  const v=document.getElementById('lyrVizBtn');if(v)v.classList.toggle('off',  !prefs.lyrViz);
  lv.classList.add('lyr-anim-blyrics'); // Better Lyrics is the one and only style
}
// Toggle bar buttons removed — controls live on keyboard shortcuts now:
//   Ctrl+V = visualizer on/off, T = cycle lyrics font.
function toggleLyricsVizPref(){
  prefs.lyrViz=!prefs.lyrViz;saveAll();applyLyricsToggles();
  resetLyricsControlsTimeout();
  if(!prefs.lyrViz)stopLyricsViz(); else if(document.getElementById('lyricsView').classList.contains('show'))startLyricsViz();
}
// Lyrics font picker: cycle through curated display fonts (Google Fonts,
// loaded lazily on first use). Persisted in prefs.lyrFont (index).
const LYR_FONTS=[
  {name:'Default', css:''},
  {name:'Poppins', css:"'Poppins',sans-serif", gf:'Poppins:wght@600;700;800'},              // clean geometric sans
  {name:'Baloo 2', css:"'Baloo 2',sans-serif", gf:'Baloo+2:wght@600;700;800'},              // chunky rounded
  {name:'Playfair', css:"'Playfair Display',serif", gf:'Playfair+Display:wght@600;700;800'},// elegant serif
  {name:'Bebas', css:"'Bebas Neue',sans-serif", gf:'Bebas+Neue'},                           // tall condensed poster
  {name:'Caveat', css:"'Caveat',cursive", gf:'Caveat:wght@600;700'},                        // handwriting
  {name:'Lobster', css:"'Lobster',cursive", gf:'Lobster'},                                  // retro script
  {name:'Abril', css:"'Abril Fatface',serif", gf:'Abril+Fatface'},                          // fat display serif
  {name:'Slab', css:"'Alfa Slab One',serif", gf:'Alfa+Slab+One'},                           // heavy slab
  {name:'Mono', css:"'Space Mono',monospace", gf:'Space+Mono:wght@400;700'},                // typewriter mono
];
prefs.lyrFont = Number.isInteger(prefs.lyrFont)&&prefs.lyrFont>=0&&prefs.lyrFont<LYR_FONTS.length ? prefs.lyrFont : 0;
const loadedLyrFonts=new Set();
function applyLyricsFont(){
  const f=LYR_FONTS[prefs.lyrFont];
  if(f.gf&&!loadedLyrFonts.has(f.gf)){
    loadedLyrFonts.add(f.gf);
    const l=document.createElement('link');l.rel='stylesheet';
    l.href='https://fonts.googleapis.com/css2?family='+f.gf+'&display=swap';
    document.head.appendChild(l);
  }
  const scroll=document.getElementById('lyricsScroll');
  if(scroll)scroll.style.fontFamily=f.css;
  const lab=document.getElementById('lyrFontLabel');
  if(lab)lab.textContent=f.name;
}
{const fb=document.getElementById('lyrFontBtn');
 if(fb)fb.onclick=()=>{prefs.lyrFont=(prefs.lyrFont+1)%LYR_FONTS.length;saveAll();applyLyricsFont();resetLyricsControlsTimeout();};}
applyLyricsFont();

// ---- Move & resize the cover and the lyrics ----------------------------------
// Drag to move, wheel to resize, both only while Adjust mode is on so the
// gestures can't fight lyric scrolling or click-to-seek. Stored as px offsets +
// a scale factor and applied via CSS transforms, so nothing reflows and
// fitLyricsText's overflow shrinking can't undo a chosen text size.
const LYR_TF_DEFAULT={dx:0,dy:0,s:1};
const LYR_SCALE_MIN=0.4, LYR_SCALE_MAX=2.6;
function lyrTf(key){
  const v=prefs[key];
  if(!v||typeof v!=='object')return {...LYR_TF_DEFAULT};
  return {dx:(+v.dx||0),dy:(+v.dy||0),
          s:Math.min(LYR_SCALE_MAX,Math.max(LYR_SCALE_MIN,(+v.s||1)))};
}
function applyLyricsTransform(){
  const lv=document.getElementById('lyricsView');
  if(!lv)return;
  const c=lyrTf('lyrCoverTf'),t=lyrTf('lyrTextTf');
  lv.style.setProperty('--lyr-cover-dx',c.dx.toFixed(1)+'px');
  lv.style.setProperty('--lyr-cover-dy',c.dy.toFixed(1)+'px');
  lv.style.setProperty('--lyr-cover-us',c.s.toFixed(3));
  lv.style.setProperty('--lyr-text-dx',t.dx.toFixed(1)+'px');
  lv.style.setProperty('--lyr-text-dy',t.dy.toFixed(1)+'px');
  lv.style.setProperty('--lyr-text-us',t.s.toFixed(3));
  const rb=document.getElementById('lyrResetBtn');
  if(rb)rb.hidden=!(c.dx||c.dy||c.s!==1||t.dx||t.dy||t.s!==1);
}
let lyrAdjustMode=false;
function setLyricsAdjust(on){
  lyrAdjustMode=!!on;
  const lv=document.getElementById('lyricsView');
  if(lv)lv.classList.toggle('lyr-adjust',lyrAdjustMode);
  const btn=document.getElementById('lyrAdjustBtn');
  if(btn)btn.setAttribute('aria-pressed',lyrAdjustMode?'true':'false');
  if(!lyrAdjustMode)saveAll();
  resetLyricsControlsTimeout();
}
function resetLyricsLayout(){
  prefs.lyrCoverTf={...LYR_TF_DEFAULT};
  prefs.lyrTextTf={...LYR_TF_DEFAULT};
  saveAll();applyLyricsTransform();
  toast('Layout reset');
}
{
  const stage=document.getElementById('lyricsStage');
  const btn=document.getElementById('lyrAdjustBtn');
  const rst=document.getElementById('lyrResetBtn');
  if(btn)btn.onclick=e=>{e.stopPropagation();setLyricsAdjust(!lyrAdjustMode);};
  if(rst)rst.onclick=e=>{e.stopPropagation();resetLyricsLayout();};
  // Which of the two adjustable groups was hit?
  const keyFor=el=>{
    if(!el||!el.closest)return null;
    if(el.closest('.lyr-cover-side'))return 'lyrCoverTf';
    if(el.closest('.lyr-lyrics-side'))return 'lyrTextTf';
    return null;
  };
  if(stage){
    let drag=null;
    stage.addEventListener('pointerdown',e=>{
      if(!lyrAdjustMode||e.button!==0)return;
      const key=keyFor(e.target);if(!key)return;
      const host=e.target.closest('.lyr-cover-side,.lyr-lyrics-side');
      const cur=lyrTf(key);
      drag={key,host,x:e.clientX,y:e.clientY,dx:cur.dx,dy:cur.dy};
      host.classList.add('dragging');
      try{stage.setPointerCapture(e.pointerId);}catch(_){}
      e.preventDefault();
    });
    stage.addEventListener('pointermove',e=>{
      if(!drag)return;
      const t=lyrTf(drag.key);
      // Divide by the scale: the element is already scaled, so a raw cursor
      // delta would move it faster (or slower) than the pointer itself.
      prefs[drag.key]={dx:drag.dx+(e.clientX-drag.x)/t.s,
                       dy:drag.dy+(e.clientY-drag.y)/t.s,s:t.s};
      applyLyricsTransform();
    });
    const endDrag=e=>{
      if(!drag)return;
      drag.host.classList.remove('dragging');
      try{stage.releasePointerCapture(e.pointerId);}catch(_){}
      drag=null;saveAll();
    };
    stage.addEventListener('pointerup',endDrag);
    stage.addEventListener('pointercancel',endDrag);
    stage.addEventListener('wheel',e=>{
      if(!lyrAdjustMode)return;
      const key=keyFor(e.target);if(!key)return;
      e.preventDefault();
      const t=lyrTf(key);
      const s=Math.min(LYR_SCALE_MAX,Math.max(LYR_SCALE_MIN,t.s*(e.deltaY<0?1.06:1/1.06)));
      prefs[key]={dx:t.dx,dy:t.dy,s};
      applyLyricsTransform();saveAll();
    },{passive:false});
  }
}
applyLyricsTransform();

// ---- Lyric video export -----------------------------------------------------
// Renders a 9:16 clip (blurred-cover background + palette gradient + artwork +
// the word-by-word wipe) to an offscreen canvas, muxes it with the LIVE
// processed audio, and downloads a .webm. MediaRecorder captures in real time,
// so a 20s clip takes 20s — there is no fast path without shipping ffmpeg.wasm.
const VID_W=1080, VID_H=1920, VID_FPS=30, VID_SECONDS=20;
let vidRecording=false, vidTapDest=null;
// Tracks when the active line changed, so the entrance animation can be timed
// from that moment the way the CSS keyframe is.
let vidLastActive=-2, vidActiveSince=0;
// cubic-bezier(.25,.46,.45,.94) — the same curve the CSS transitions use.
// Newton-solves x(u)=p, then returns y(u).
function vidEase(p){
  const x1=.25,y1=.46,x2=.45,y2=.94;
  const cx=3*x1,bx=3*(x2-x1)-cx,ax=1-cx-bx;
  const cy=3*y1,by=3*(y2-y1)-cy,ay=1-cy-by;
  let u=p;
  for(let i=0;i<6;i++){
    const err=((ax*u+bx)*u+cx)*u-p;
    const d=(3*ax*u+2*bx)*u+cx;
    if(Math.abs(d)<1e-6)break;
    u-=err/d;
  }
  u=Math.max(0,Math.min(1,u));
  return ((ay*u+by)*u+cy)*u;
}

// Parallel branch off the analyser: the recorder gets the same EQ'd, panned,
// volume-adjusted signal the speakers do, and playback is undisturbed.
function lyricVideoAudioTap(){
  initAudioGraph();
  if(!vidTapDest){
    vidTapDest=actx.createMediaStreamDestination();
    analyser.connect(vidTapDest);
  }
  return vidTapDest;
}
function vidPickMime(){
  const opts=['video/webm;codecs=vp9,opus','video/webm;codecs=vp8,opus','video/webm'];
  return opts.find(m=>{try{return MediaRecorder.isTypeSupported(m);}catch(_){return false;}})||'';
}
function vidRoundRect(x,a,b,s,r){x.beginPath();x.moveTo(a+r,b);x.arcTo(a+s,b,a+s,b+s,r);
  x.arcTo(a+s,b+s,a,b+s,r);x.arcTo(a,b+s,a,b,r);x.arcTo(a,b,a+s,b,r);x.closePath();}
// Greedy wrap into at most maxLines rows of <=maxW px.
function vidWrap(x,words,maxW,maxLines){
  const rows=[[]];
  for(const w of words){
    const row=rows[rows.length-1];
    const trial=[...row,w].map(q=>q.text).join(' ');
    if(row.length&&x.measureText(trial).width>maxW&&rows.length<maxLines)rows.push([w]);
    else row.push(w);
  }
  return rows;
}
async function exportLyricVideo(seconds=VID_SECONDS){
  if(vidRecording){toast('Already recording');return;}
  if(typeof MediaRecorder==='undefined'||!HTMLCanvasElement.prototype.captureStream){
    toast('Video export needs Chrome, Edge or Firefox');return;}
  const song=currentSong();
  if(!song){toast('Nothing playing');return;}
  const mime=vidPickMime();
  if(!mime){toast('No supported video encoder');return;}

  // Artwork must be CORS-clean, otherwise the canvas taints and capture fails.
  // Falling back to a plain gradient beats failing the whole export.
  const art=await new Promise(res=>{
    if(!song.art)return res(null);
    const im=new Image();
    if(/^https?:/i.test(song.art))im.crossOrigin='anonymous';
    im.onload=()=>res(im);im.onerror=()=>res(null);im.src=song.art;
  });

  const cs=getComputedStyle(document.documentElement);
  const cPrim=(cs.getPropertyValue('--color-primary')||'').trim()||'#7a3cff';
  const cSec=(cs.getPropertyValue('--color-secondary')||'').trim()||'#3c2a6e';
  const cAcc=(cs.getPropertyValue('--color-accent')||'').trim()||'#ff4d8d';

  const cv=document.createElement('canvas');cv.width=VID_W;cv.height=VID_H;
  const x=cv.getContext('2d');
  const font=(LYR_FONTS[prefs.lyrFont]&&LYR_FONTS[prefs.lyrFont].css)||'system-ui,sans-serif';

  const draw=()=>{
    // Raw currentTime, not the smoothed clock: this records in real time off the
    // element, and live=false drops the output-latency term (see the offset note).
    const t=audio.currentTime+currentLyricsOffset(false);
    x.clearRect(0,0,VID_W,VID_H);
    // Background: blurred cover, palette gradient, then a scrim so text stays
    // legible over any artwork.
    x.save();
    if(art){x.filter='blur(90px) saturate(1.7) brightness(.62)';
      const s=Math.max(VID_W,VID_H)*1.35,ox=(VID_W-s)/2,oy=(VID_H-s)/2;
      x.drawImage(art,ox,oy,s,s);x.filter='none';}
    else{x.fillStyle=cPrim;x.fillRect(0,0,VID_W,VID_H);}
    x.restore();
    const g=x.createLinearGradient(0,0,VID_W,VID_H);
    g.addColorStop(0,cPrim);g.addColorStop(1,cSec);
    x.globalAlpha=.42;x.fillStyle=g;x.fillRect(0,0,VID_W,VID_H);x.globalAlpha=1;
    x.fillStyle='rgba(0,0,0,0.40)';x.fillRect(0,0,VID_W,VID_H);

    const AS=640,AX=(VID_W-AS)/2,AY=250;
    if(art){x.save();x.shadowColor='rgba(0,0,0,.65)';x.shadowBlur=70;x.shadowOffsetY=26;
      vidRoundRect(x,AX,AY,AS,44);x.clip();x.drawImage(art,AX,AY,AS,AS);x.restore();}

    x.textAlign='center';x.fillStyle='#fff';
    x.font=`700 52px ${font}`;
    x.fillText(String(song.title||'').slice(0,42),VID_W/2,AY+AS+110);
    x.globalAlpha=.72;x.font=`500 38px ${font}`;
    x.fillText(String(song.artist||'').slice(0,46),VID_W/2,AY+AS+168);
    x.globalAlpha=1;

    // --- Lyrics: the same 3-line window and per-word wipe as the on-screen
    // view (.lyr-anim-blyrics in app.css). Left-aligned, sung lines gone,
    // active + upcoming + near at decreasing opacity/scale with blur.
    let active=-1;
    for(let i=0;i<parsedLyrics.length;i++){
      const lt=parsedLyrics[i].t;
      if(lt!=null){if(lt<=t)active=i;else break;}
    }
    if(active!==vidLastActive){vidLastActive=active;vidActiveSince=performance.now();}
    const LX=100, ANCHOR=1330, FS=56, FS_ACTIVE=Math.round(FS*1.34), MAXW=VID_W-200;
    // Mirrors the CSS state table exactly.
    const STATES=[
      {i:active,   op:1,   sc:1,   blur:0,   fs:FS_ACTIVE},
      {i:active+1, op:.55, sc:.92, blur:0.6, fs:FS},
      {i:active+2, op:.28, sc:.84, blur:1.6, fs:FS},
    ];
    let ly=ANCHOR;
    for(const st of STATES){
      const l=st.i>=0?parsedLyrics[st.i]:null;
      if(!l)continue;
      const isActive=st.i===active;
      x.save();
      x.translate(LX,ly);
      x.scale(st.sc,st.sc);          // CSS transform-origin:left center
      if(isActive){                   // lyrLineEnter: rises 14px over .55s
        const p=Math.min(1,(performance.now()-vidActiveSince)/550);
        x.translate(0,14*(1-vidEase(p)));
      }
      if(st.blur)x.filter=`blur(${st.blur}px)`;
      x.globalAlpha=st.op;
      x.font=`700 ${st.fs}px ${font}`;
      x.textAlign='left';x.textBaseline='alphabetic';
      const nextLineT=(parsedLyrics[st.i+1]&&parsedLyrics[st.i+1].t!=null)
        ?parsedLyrics[st.i+1].t:(l.t+4);
      const words=(lyricsMode==='word'&&l.words&&l.words.length)
        ? l.words.map((w,wi)=>{
            if(!isActive)return {text:w.text,wp:0};   // only the active line wipes
            const sp=resolveWordSpan(l,wi,nextLineT);
            return {text:w.text,wp:t<=sp.t?0:(t>=sp.end?1:(t-sp.t)/(sp.end-sp.t))};})
        : String(l.text||'').split(/\s+/).filter(Boolean)
            .map(w=>({text:w,wp:isActive?1:0}));
      const rows=vidWrap(x,words,MAXW/st.sc,3);
      rows.forEach((row,ri)=>{
        let cx=0;const ry=ri*st.fs*1.26;   // CSS line-height:1.26
        row.forEach((w,i)=>{
          const seg=w.text+(i<row.length-1?' ':'');
          const wdt=x.measureText(seg).width;
          x.fillStyle='rgba(255,255,255,0.35)';   // unsung glyph colour
          x.fillText(seg,cx,ry);
          if(w.wp>0){
            // The ::after overlay: a soft edge 30% of the word wide, its leading
            // edge at wp*130%, so the fill sweeps rather than stepping.
            const a=wdt*(w.wp*1.3-0.3), b=wdt*(w.wp*1.3);
            const gr=x.createLinearGradient(cx+a,0,cx+b,0);
            gr.addColorStop(0,'#fff');gr.addColorStop(1,'rgba(255,255,255,0)');
            x.fillStyle=gr;x.fillText(seg,cx,ry);
          }
          cx+=wdt;
        });
      });
      x.restore();
      ly+=(rows.length*st.fs*1.26+st.fs*0.42)*st.sc;
    }
    x.globalAlpha=1;x.filter='none';x.textAlign='center';
    const d=audio.duration||0,p=d?Math.min(1,audio.currentTime/d):0;
    x.fillStyle='rgba(255,255,255,0.22)';x.fillRect(120,VID_H-150,VID_W-240,8);
    x.fillStyle=cAcc;x.fillRect(120,VID_H-150,(VID_W-240)*p,8);
  };

  // Audio must be running: the clip needs sound and the lyrics need to advance.
  if(audio.paused){try{await audio.play();}catch(_){}}
  const tap=lyricVideoAudioTap();
  if(actx.state==='suspended'){try{await actx.resume();}catch(_){}}

  draw();
  const stream=cv.captureStream(VID_FPS);
  tap.stream.getAudioTracks().forEach(tr=>stream.addTrack(tr));
  let rec;
  try{rec=new MediaRecorder(stream,{mimeType:mime,videoBitsPerSecond:8e6});}
  catch(e){toast('Recorder failed: '+e.message);return;}

  const chunks=[];
  rec.ondataavailable=e=>{if(e.data&&e.data.size)chunks.push(e.data);};
  let raf=null;
  const tick=()=>{if(!vidRecording)return;draw();raf=requestAnimationFrame(tick);};
  const btn=document.getElementById('lyrVideoBtn');
  rec.onstop=()=>{
    vidRecording=false;
    if(raf)cancelAnimationFrame(raf);
    stream.getVideoTracks().forEach(tr=>tr.stop());
    const blob=new Blob(chunks,{type:mime.split(';')[0]});
    const safe=String(song.title||'lyric-video').replace(/[^\w\-]+/g,'_').slice(0,60);
    const a=document.createElement('a');
    a.href=URL.createObjectURL(blob);a.download=safe+'.webm';a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),10000);
    if(btn)btn.textContent='🎬 Video';
    toast('Video saved ('+(Math.round(blob.size/1e5)/10)+' MB)');
  };

  vidRecording=true;rec.start(250);tick();
  toast('Recording '+seconds+'s — keep this tab visible');
  const t0=Date.now();
  const countdown=setInterval(()=>{
    const left=Math.max(0,seconds-Math.round((Date.now()-t0)/1000));
    if(btn)btn.textContent='● '+left+'s';
    if(!vidRecording||left<=0)clearInterval(countdown);
  },250);
  // Stop at the requested length, or early if the track ends first.
  const stop=()=>{if(rec.state!=='inactive')rec.stop();audio.removeEventListener('ended',stop);};
  audio.addEventListener('ended',stop);
  setTimeout(stop,seconds*1000);
}
{const vb=document.getElementById('lyrVideoBtn');
 if(vb)vb.onclick=e=>{e.stopPropagation();exportLyricVideo();};}

// ---- Lyric share card: hover a line -> share icon -> downloads a pretty
// 1080x1080 PNG (accent gradient + cover + the lyric line + song credits). ----
{
  const lv=document.getElementById('lyricsView');
  const shareBtn=document.createElement('button');
  shareBtn.id='lyrShareBtn';shareBtn.title='Share this lyric';
  shareBtn.innerHTML='<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>';
  lv.appendChild(shareBtn);
  let shareText='',shareIdx=-1,shareSongId=null;
  document.getElementById('lyricsScroll').addEventListener('mouseover',e=>{
    const line=e.target.closest('.lyr-line');
    if(!line||!line.textContent.trim())return;
    cancelShareHide();
    shareText=line.textContent.trim();
    shareIdx=parseInt(line.dataset.i,10);
    shareSongId=queue[currentIndex]||null; // capture NOW: the track may change before the click
    const r=line.getBoundingClientRect(),vr=lv.getBoundingClientRect();
    shareBtn.style.top=(r.top-vr.top+r.height/2-15)+'px';
    shareBtn.style.left=Math.max(8,r.left-vr.left-42)+'px';
    shareBtn.classList.add('show');
  });
  let shareHideT=null;
  const hideShareSoon=()=>{clearTimeout(shareHideT);shareHideT=setTimeout(()=>shareBtn.classList.remove('show'),500);};
  const cancelShareHide=()=>clearTimeout(shareHideT);
  document.getElementById('lyricsScroll').addEventListener('mouseleave',hideShareSoon);
  shareBtn.addEventListener('mouseenter',cancelShareHide);
  shareBtn.addEventListener('mouseleave',hideShareSoon);
  shareBtn.onclick=()=>{
    if(!shareText)return;
    // The song changed since the hover — the captured lyric no longer matches
    // the playing track's credits/lyrics; don't produce a mismatched card.
    if(shareSongId&&queue[currentIndex]!==shareSongId){shareBtn.classList.remove('show');toast('Song changed — hover a lyric again');return;}
    makeLyricShareCard(shareText,shareIdx);
  };
}
async function makeLyricShareCard(text,idx){
  // queue holds song IDs, not song objects — resolve to the real song record.
  const song=currentSong()||{};
  // Next 1-2 lines of the song after the picked one, for context.
  let after=[];
  if(Number.isInteger(idx)&&idx>=0&&typeof parsedLyrics!=='undefined'&&Array.isArray(parsedLyrics)){
    after=parsedLyrics.slice(idx+1,idx+3).map(l=>(l.text||'').trim()).filter(Boolean);
  }
  const c=document.createElement('canvas');c.width=1080;c.height=1080;
  const x=c.getContext('2d');
  const cs=getComputedStyle(document.body);
  const col1=(cs.getPropertyValue('--color-primary')||'').trim()||'#7a3cff';
  const col2=(cs.getPropertyValue('--color-accent')||'').trim()||'#ff4d8d';
  const g=x.createLinearGradient(0,0,1080,1080);
  g.addColorStop(0,col1);g.addColorStop(1,col2);
  x.fillStyle=g;x.fillRect(0,0,1080,1080);
  x.fillStyle='rgba(0,0,0,0.42)';x.fillRect(0,0,1080,1080);
  // big cover, centered near the top. Try the art actually displayed in the
  // lyrics view first (it may be a higher-res provider URL than song.art),
  // then song.art, each direct + via a CORS-friendly proxy.
  let hasCover=false;
  const loadArt=url=>new Promise((res,rej)=>{
    const img=new Image();img.crossOrigin='anonymous';
    img.onload=()=>res(img);img.onerror=rej;
    setTimeout(rej,4000);img.src=url;
  });
  const shownArt=(document.getElementById('lyricsCoverArt')||{}).src||'';
  const candidates=[];
  for(const u of [shownArt,song.art]){
    if(!u)continue;
    candidates.push(u);
    if(/^https?:\/\//.test(u)&&!u.startsWith(location.origin))
      candidates.push('https://wsrv.nl/?url='+encodeURIComponent(u));
  }
  for(const u of candidates){
    let img;
    try{img=await loadArt(u);}catch(e){continue;}
    // Verify on a throwaway canvas first: drawing a CORS-tainted image would
    // poison the real card canvas permanently and kill the download.
    try{
      const t=document.createElement('canvas');t.width=t.height=8;
      t.getContext('2d').drawImage(img,0,0,8,8);
      t.toDataURL();
    }catch(e){continue;}
    const s=300,px=(1080-s)/2,py=90,rad=32;
    x.save();
    x.shadowColor='rgba(0,0,0,0.5)';x.shadowBlur=50;x.shadowOffsetY=16;
    x.beginPath();
    if(x.roundRect)x.roundRect(px,py,s,s,rad);else x.rect(px,py,s,s);
    x.fillStyle='#000';x.fill();
    x.shadowColor='transparent';x.shadowBlur=0;x.shadowOffsetY=0;
    x.clip();
    x.drawImage(img,px,py,s,s);
    x.restore();
    hasCover=true;break;
  }
  // song credits, centered under the cover
  x.textAlign='center';
  const credY=hasCover?455:180;
  x.fillStyle='rgba(255,255,255,0.95)';
  x.font='600 40px system-ui,sans-serif';
  x.fillText((song.title||'').slice(0,32),540,credY);
  x.fillStyle='rgba(255,255,255,0.6)';
  x.font='500 30px system-ui,sans-serif';
  x.fillText((song.artist||'').slice(0,36),540,credY+44);
  // helper: word-wrap a string at a given font/width
  const wrap=(str,font,max)=>{
    x.font=font;
    const out=[];let cur='';
    for(const w of str.split(/\s+/)){
      const t=cur?cur+' '+w:w;
      if(x.measureText(t).width>max&&cur){out.push(cur);cur=w;}else cur=t;
    }
    if(cur)out.push(cur);
    return out;
  };
  const mainFont='700 66px system-ui,sans-serif';
  const nextFont='600 44px system-ui,sans-serif';
  const mainLines=wrap(text,mainFont,900).slice(0,4);
  // wrap the follow-up lines at the smaller size (max 2 rows total)
  const nextLines=[];
  for(const a of after){for(const l of wrap(a,nextFont,860)){if(nextLines.length<2)nextLines.push(l);}}
  // vertically center the lyric block in the space below the credits
  const blockH=mainLines.length*84+(nextLines.length?24+nextLines.length*58:0);
  let y=(hasCover?540:260)+Math.max(30,((hasCover?940:990)-(hasCover?540:260)-blockH)/2)+60;
  x.fillStyle='#fff';
  x.shadowColor='rgba(0,0,0,0.35)';x.shadowBlur=24;
  x.font=mainFont;
  for(let i=0;i<mainLines.length;i++){
    x.fillText((i===0?'“':'')+mainLines[i]+(i===mainLines.length-1?'”':''),540,y);y+=84;
  }
  // the next lines, dimmer + smaller, continuing the song
  if(nextLines.length){
    y+=24;
    x.fillStyle='rgba(255,255,255,0.55)';
    x.font=nextFont;
    for(const l of nextLines){x.fillText(l,540,y);y+=58;}
  }
  x.shadowColor='transparent';x.shadowBlur=0;
  // watermark
  x.textAlign='center';
  x.fillStyle='rgba(255,255,255,0.55)';
  x.font='700 30px system-ui,sans-serif';
  x.fillText('W A V E L Y',540,1005);
  x.textAlign='left';
  c.toBlob(bl=>{
    if(!bl)return;
    const u=URL.createObjectURL(bl);
    const a=document.createElement('a');a.href=u;
    a.download=('wavely-'+(song.title||'lyric')).replace(/[^a-z0-9-]+/gi,'-').toLowerCase()+'.png';
    a.click();setTimeout(()=>URL.revokeObjectURL(u),5000);
  },'image/png');
}

// ==== Download current song with lyrics (key D on lyrics page) ====
// Single file: the tagging pipeline embeds cover art (APIC/covr) and
// line-synced lyrics (USLT/©lyr).
function downloadSongWithLyrics(){
  const song=currentSong();
  if(!song){toast('No song playing');return;}
  // Online songs (search/radio) live in saavnSongCache, not the library —
  // route them straight to the stream downloader.
  if(song.streamUrl){downloadSaavnSong(song.id);return;}
  downloadSong(song.id);
}

let lyricsControlsTimeout;
function resetLyricsControlsTimeout() {
  const lv = document.getElementById('lyricsView');
  if (!lv || !lv.classList.contains('show')) return;
  lv.classList.remove('controls-hidden');
  document.body.style.cursor = 'default';
  clearTimeout(lyricsControlsTimeout);
  // While adjusting, the toggles ARE the tool — fading them out mid-drag would
  // hide the Adjust/Reset buttons the user is working with.
  if (lyrAdjustMode) return;
  lyricsControlsTimeout = setTimeout(() => {
    if (lv.classList.contains('show')) {
      lv.classList.add('controls-hidden');
      document.body.style.cursor = 'none';
    }
  }, 3000);
}
window.addEventListener('mousemove', resetLyricsControlsTimeout);
window.addEventListener('keydown', resetLyricsControlsTimeout);
window.addEventListener('click', resetLyricsControlsTimeout);

// Keeps the fullscreen-lyrics seek bar and time readout live. toggleLyrics() seeds
// these on open, but nothing advanced them afterwards, so the bar sat frozen for
// the whole track. Cheap early-out means this costs nothing while the view is shut.
function syncLyricsTransport(){
  const lv=document.getElementById('lyricsView');
  if(!lv||!lv.classList.contains('show'))return;
  const d=audio.duration;
  const pct=(d&&isFinite(d))?Math.min(100,(audio.currentTime/d)*100):0;
  const fill=document.getElementById('lyrProgressFill');if(fill)fill.style.width=pct+'%';
  const cur=document.getElementById('lyrCurTime');if(cur)cur.textContent=fmt(audio.currentTime||0);
  const dur=document.getElementById('lyrDurTime');if(dur)dur.textContent=(d&&isFinite(d))?fmt(d):'0:00';
  const bar=document.getElementById('lyrProgressBar');if(bar)bar.setAttribute('aria-valuenow',Math.round(pct));
}
// Lyrics view inline controls
const lyrPrevBtn=document.getElementById('lyrPrev');if(lyrPrevBtn)lyrPrevBtn.onclick=()=>prevSong();
const lyrPlayBtn=document.getElementById('lyrPlay');if(lyrPlayBtn)lyrPlayBtn.onclick=()=>togglePlay();
const lyrNextBtn=document.getElementById('lyrNext');if(lyrNextBtn)lyrNextBtn.onclick=()=>nextSong(false);
// Lyrics view progress scrubbing
(function(){
  const bar=document.getElementById('lyrProgressBar');
  if(!bar)return;
  const seek=e=>{const r=bar.getBoundingClientRect();const pct=Math.max(0,Math.min(1,(e.clientX-r.left)/r.width));if(audio.duration)audio.currentTime=pct*audio.duration;syncLyricsTransport();};
  // Pointer events so scrubbing works with touch and pen too, matching #progress.
  let dragging=false;
  bar.addEventListener('pointerdown',e=>{dragging=true;seek(e);});
  document.addEventListener('pointermove',e=>{if(dragging)seek(e);});
  document.addEventListener('pointerup',()=>dragging=false);
  document.addEventListener('pointercancel',()=>dragging=false);
})();
// Lyrics view shuffle, repeat, mute, volume, heart
(function(){
  const lyrShufBtn=document.getElementById('lyrShuffle');
  if(lyrShufBtn)lyrShufBtn.onclick=()=>{shuffle=!shuffle;saveAll();updatePlayUI();if(shuffle&&currentIndex>=0)shuffleQueue(currentIndex),currentIndex=0,renderQueue();preloadNextSong();toast(shuffle?'Shuffle on':'Shuffle off');};
  const lyrRepBtn=document.getElementById('lyrRepeat');
  if(lyrRepBtn)lyrRepBtn.onclick=()=>{repeat=repeat==='off'?'all':repeat==='all'?'one':'off';saveAll();updatePlayUI();preloadNextSong();};
  const lyrMuteBtn=document.getElementById('lyrMute');
  if(lyrMuteBtn)lyrMuteBtn.onclick=()=>{playerMuted=!playerMuted;syncAudioElementLevels();const bm=document.getElementById('btnMute');bm.innerHTML=playerMuted?SVG_MUTED:SVG_VOL;bm.setAttribute('aria-pressed',playerMuted?'true':'false');bm.setAttribute('aria-label',playerMuted?'Unmute':'Mute');};
  const lyrVolEl=document.getElementById('lyrVol');
  if(lyrVolEl){
    function setLyrVol(e){const r=lyrVolEl.getBoundingClientRect();const pct=Math.max(0,Math.min(1,(e.clientX-r.left)/r.width));setPlayerVolume(pct);}
    let lyrVolDrag=false;
    lyrVolEl.addEventListener('pointerdown',e=>{lyrVolDrag=true;setLyrVol(e);});
    document.addEventListener('pointermove',e=>{if(lyrVolDrag)setLyrVol(e);});
    document.addEventListener('pointerup',()=>lyrVolDrag=false);
    document.addEventListener('pointercancel',()=>lyrVolDrag=false);
  }
  const lyrHeartBtn=document.getElementById('lyrBarHeart');
  if(lyrHeartBtn)lyrHeartBtn.onclick=()=>toggleLove(queue[currentIndex]);
})();



//=================== QUEUE PANEL ===================
function renderQueue(){
  const ql=document.getElementById('queueList');
  if(document.getElementById('tabHistory').classList.contains('active')){
    ql.innerHTML=history.slice(0,30).map(e=>{const s=restoreHistorySong(e);if(!s)return'';
      return `<div class="q-item" onclick="playSong('${s.id}')"><img src="${s.art}" alt="Track artwork"><div class="q-meta"><div>${esc(s.title)}</div><div style="opacity:.85;font-size:11px">${esc(s.artist)}</div></div></div>`;}).join('');
    return;
  }
  let h=`<div class="queue-toolbar">
    <button class="pill-btn accent" onclick="openAddQueueModal()">+ Add Queue</button>
    ${queue.length>1?`<button class="pill-btn" onclick="clearQueueAfterCurrent()">Clear Queue</button>`:''}
  </div>
  <div class="queue-count">Playing Next · ${Math.max(0,queue.length-(currentIndex+1))} up next</div>`;
  queue.forEach((id,i)=>{const s=getSongById(id);if(!s)return;
    h+=`<div class="q-item ${i===currentIndex?'current':''}" data-queue-index="${i}">
      <div class="q-drag" title="Drag to reorder">::</div>
      <img src="${s.art}" alt="Track artwork">
      <div class="q-meta"><div>${esc(s.title)}</div><div style="opacity:.85;font-size:11px">${esc(s.artist)}</div></div>
      ${i===currentIndex?'':`<button class="q-remove" title="Remove from queue" data-remove-queue="${i}">x</button>`}
    </div>`;});
  if(infinitePlay)h+=`<div style="text-align:center;opacity:.85;font-size:11px;margin-top:10px">Infinite playback on - related songs auto-added</div>`;
  ql.innerHTML=h;
  attachQueueDragHandlers();
}
function attachQueueDragHandlers(){
  const ql=document.getElementById('queueList');
  ql.querySelectorAll('.q-item[data-queue-index]').forEach(item=>{
    item.onclick=e=>{
      if(e.target.closest('.q-drag,.q-remove'))return;
      const i=+item.dataset.queueIndex;
      if(queue[i]){currentIndex=i;playSong(queue[i],true);}
    };
    item.oncontextmenu=e=>{e.preventDefault();const id=queue[+item.dataset.queueIndex];if(id)showSongContext(e,id);};
    const handle=item.querySelector('.q-drag');
    if(handle)handle.onpointerdown=e=>startQueuePointerDrag(e,item);
  });
  ql.querySelectorAll('[data-remove-queue]').forEach(btn=>{
    btn.onclick=e=>{e.stopPropagation();removeQueueItem(+btn.dataset.removeQueue);};
  });
}
function startQueuePointerDrag(e,item){
  e.preventDefault();
  e.stopPropagation();
  const ql=document.getElementById('queueList');
  const from=+item.dataset.queueIndex;
  let over=item;
  item.classList.add('dragging');
  try{item.setPointerCapture?.(e.pointerId);}catch(_){}
  const move=ev=>{
    const el=document.elementFromPoint(ev.clientX,ev.clientY)?.closest?.('.q-item[data-queue-index]');
    if(!el||!ql.contains(el))return;
    if(over&&over!==el)over.classList.remove('drop-target');
    over=el;
    over.classList.add('drop-target');
  };
  const cleanup=()=>{
    try{item.releasePointerCapture?.(e.pointerId);}catch(_){}
    document.removeEventListener('pointermove',move);
    document.removeEventListener('pointerup',up);
    document.removeEventListener('pointercancel',cancel);
    ql.querySelectorAll('.dragging,.drop-target').forEach(x=>x.classList.remove('dragging','drop-target'));
  };
  const up=ev=>{
    const dropEl=document.elementFromPoint(ev.clientX,ev.clientY)?.closest?.('.q-item[data-queue-index]');
    if(dropEl&&ql.contains(dropEl))over=dropEl;
    const to=over?+over.dataset.queueIndex:from;
    cleanup();
    moveQueueItem(from,to);
  };
  const cancel=()=>cleanup(); // touch-scroll etc. aborted the drag
  document.addEventListener('pointermove',move);
  document.addEventListener('pointerup',up,{once:true});
  document.addEventListener('pointercancel',cancel,{once:true});
}
function moveQueueItem(from,to){
  if(!Number.isInteger(from)||!Number.isInteger(to)||from<0||to<0||from>=queue.length||to>=queue.length||from===to)return;
  const movingCurrent=from===currentIndex;
  const [id]=queue.splice(from,1);
  queue.splice(to,0,id);
  if(movingCurrent)currentIndex=to;
  else if(from<currentIndex&&to>=currentIndex)currentIndex--;
  else if(from>currentIndex&&to<=currentIndex)currentIndex++;
  saveAll();renderQueue();preloadNextSong();
}
function removeQueueItem(i){
  if(i===currentIndex){toast('Current song stays in queue');return;}
  if(i<0||i>=queue.length)return;
  queue.splice(i,1);
  if(i<currentIndex)currentIndex--;
  saveAll();renderQueue();preloadNextSong();
  if(currentView==='queue')render('queue');
}
function clearQueueAfterCurrent(){
  queue=queue.slice(0,Math.max(0,currentIndex+1));
  saveAll();renderQueue();preloadNextSong();
  if(currentView==='queue')render('queue');
}
function openAddQueueModal(){
  openModal(`<h2>Add Queue</h2>
    <div class="field"><label>Search songs</label><input id="addQueueSearch" placeholder="Title, artist, album"></div>
    <div style="display:flex;gap:8px;margin-bottom:8px">
      <button class="pill-btn accent" id="addQueueVisible">Add Visible</button>
      <button class="pill-btn" onclick="closeModal()">Done</button>
    </div>
    <div class="add-queue-list" id="addQueueRows"></div>`);
  const input=document.getElementById('addQueueSearch');
  let aqTimer=null;
  input.oninput=()=>{clearTimeout(aqTimer);aqTimer=setTimeout(()=>renderAddQueueRows(input.value),120);};
  document.getElementById('addQueueVisible').onclick=()=>{
    let added=0;
    document.querySelectorAll('[data-add-queue]').forEach(btn=>{
      if(!queue.includes(btn.dataset.addQueue)){addToQueue(btn.dataset.addQueue,{silent:true});added++;}
    });
    toast(added?`Added ${added} song${added!==1?'s':''} to queue`:'All visible songs already queued');
    renderAddQueueRows(input.value); // refresh rows so "Add" buttons reflect the new queue state
  };
  renderAddQueueRows('');
  requestAnimationFrame(()=>input.focus());
}
function renderAddQueueRows(term){
  const box=document.getElementById('addQueueRows');if(!box)return;
  term=(term||'').toLowerCase().trim();
  const list=songs.filter(s=>{
    if(!term)return true;
    return [s.title,s.artist,s.album].some(x=>String(x||'').toLowerCase().includes(term));
  }).slice(0,200);
  box.innerHTML=list.length?list.map(s=>`<div class="add-queue-row">
    <img src="${s.art}" alt="Track artwork">
    <div class="meta"><div class="title">${esc(s.title)}</div><div class="sub">${esc(s.artist)} · ${esc(s.album||'')}</div></div>
    <button class="pill-btn ${queue.includes(s.id)?'added':''}" data-add-queue="${s.id}" ${queue.includes(s.id)?'disabled':''}>${queue.includes(s.id)?'Added':'Add'}</button>
  </div>`).join(''):`<div style="opacity:.85;text-align:center;padding:28px">No songs found</div>`;
  box.querySelectorAll('[data-add-queue]').forEach(btn=>{
    btn.onclick=()=>{addToQueue(btn.dataset.addQueue);btn.textContent='Added';btn.disabled=true;btn.classList.add('added');};
  });
}
document.getElementById('tabUpNext').onclick=()=>{document.getElementById('tabUpNext').classList.add('active');document.getElementById('tabHistory').classList.remove('active');renderQueue();};
document.getElementById('tabHistory').onclick=()=>{document.getElementById('tabHistory').classList.add('active');document.getElementById('tabUpNext').classList.remove('active');renderQueue();};

//=================== IMPORT (with ID3 + FLAC Vorbis comments) ===================
// .mp4 is the same ISO-BMFF container as .m4a. A "song in an MP4" reports
// type "video/mp4" (even when it holds only an AAC track), so the extension
// list — not the MIME prefix — is what lets it through. <audio> plays the audio
// track and ignores any video track, so it needs no special playback path.
const SUPPORTED_AUDIO_EXTS=['mp3','flac','aac','m4a','mp4','ogg','oga','wav','opus'];
function fileExt(file){return (file.name.split('.').pop()||'').toLowerCase();}
function isSupportedAudioFile(file){return (file.type&&file.type.startsWith('audio/'))||SUPPORTED_AUDIO_EXTS.includes(fileExt(file));}
function canPlayImportedFile(file){
  const ext=fileExt(file);
  const byExt={
    flac:['audio/flac','audio/x-flac'],mp3:['audio/mpeg','audio/mp3'],aac:['audio/aac','audio/mp4'],
    m4a:['audio/mp4','audio/x-m4a'],mp4:['audio/mp4','video/mp4'],ogg:['audio/ogg','audio/ogg; codecs="vorbis"'],oga:['audio/ogg'],
    wav:['audio/wav','audio/x-wav'],opus:['audio/opus','audio/ogg; codecs="opus"']
  };
  const candidates=[file.type,...(byExt[ext]||[])].filter(Boolean);
  if(!candidates.length||!audio.canPlayType)return true;
  return candidates.some(t=>audio.canPlayType(t)!=='');
}
// Convert an embedded-art Blob into a downscaled JPEG data URL so it survives reloads
// (raw blob: URLs are invalid after a page reload). Falls back to a full data URL on failure.
async function blobToDataURL(blob,maxDim=512){
  try{
    const bitmap=await createImageBitmap(blob);
    const scale=Math.min(1,maxDim/Math.max(bitmap.width,bitmap.height));
    const w=Math.max(1,Math.round(bitmap.width*scale)),h=Math.max(1,Math.round(bitmap.height*scale));
    const c=document.createElement('canvas');c.width=w;c.height=h;
    const cx=c.getContext('2d');cx.drawImage(bitmap,0,0,w,h);
    if(bitmap.close)bitmap.close();
    return c.toDataURL('image/jpeg',0.82);
  }catch(e){
    return await new Promise(res=>{const fr=new FileReader();fr.onload=()=>res(fr.result);fr.onerror=()=>res(null);fr.readAsDataURL(blob);});
  }
}
// An MP4 whose cover art is a still-image video track carries no covr atom, so
// grab a frame and use that as the artwork. Resolves null for audio-only MP4s
// (no video track to read) and on any decode failure.
function videoFrameDataURL(file,maxDim=512){
  return new Promise(res=>{
    const v=document.createElement('video');
    const url=URL.createObjectURL(file);
    let done=false,seeking=false;
    const finish=val=>{
      if(done)return;done=true;clearTimeout(timer);
      v.removeAttribute('src');try{v.load();}catch(e){}
      URL.revokeObjectURL(url);res(val);
    };
    const timer=setTimeout(()=>finish(null),8000);
    const draw=()=>{try{
      const w=v.videoWidth,h=v.videoHeight;
      if(!w||!h)return finish(null);
      const scale=Math.min(1,maxDim/Math.max(w,h));
      const c=document.createElement('canvas');
      c.width=Math.max(1,Math.round(w*scale));c.height=Math.max(1,Math.round(h*scale));
      c.getContext('2d').drawImage(v,0,0,c.width,c.height);
      finish(c.toDataURL('image/jpeg',0.82));
    }catch(e){finish(null);}};
    v.muted=true;v.preload='auto';v.playsInline=true;
    v.onerror=()=>finish(null);
    v.onloadedmetadata=()=>{
      if(!v.videoWidth)return finish(null);
      // Seek a little in so a fade-from-black intro doesn't become the cover.
      if(Number.isFinite(v.duration)&&v.duration>0.5){seeking=true;v.currentTime=Math.min(1,v.duration*0.1);}
    };
    v.onloadeddata=()=>{if(!seeking)draw();};
    v.onseeked=draw;
    v.src=url;
  });
}
async function handleFiles(files,opts={}){
  const picked=[...(files||[])];
  const arr=picked.filter(f=>isSupportedAudioFile(f)&&(!opts.onlyFlac||fileExt(f)==='flac'));
  if(!arr.length){toast(opts.onlyFlac?'No FLAC files selected':'No supported audio files found');return;}
  const maybeUnsupported=arr.filter(f=>!canPlayImportedFile(f));
  if(maybeUnsupported.length)toast(maybeUnsupported.length+' file(s) imported, but this browser may not play the format natively');
  const bar=document.getElementById('importBar');bar.style.display='block';
  let done=0,added=0,failed=0,lyricsChanged=false;
  for(const file of arr){
    const id='song_'+Date.now()+'_'+Math.random().toString(36).slice(2,7);
    try{
      const tag=await readTags(file);
      const stored=await idbPut('audio_blobs',id,file);
      if(!stored){failed++;done++;bar.textContent=`Importing... ${done}/${arr.length}`;continue;}
      const name=file.name.replace(/\.[^.]+$/,'');
      let art=genArt(songs.length,(tag.artist||name).slice(0,2).toUpperCase());
      if(tag.art instanceof Blob){ try{ art=await blobToDataURL(tag.art); }catch(e){} }
      else if(['mp4','m4a','m4b'].includes(fileExt(file))){
        try{ const frame=await videoFrameDataURL(file); if(frame)art=frame; }catch(e){}
      }
      const song={id,title:tag.title||name,artist:tag.artist||'Unknown Artist',album:tag.album||'Unknown Album',
        genre:tag.genre||'Unknown',year:tag.year||'',track:tag.track||0,duration:0,added:Date.now(),
        format:fileExt(file).toUpperCase(),art};
      if(tag.lyrics){lyricsStore[id]=tag.lyrics;lyricsChanged=true;}
      songs.push(song);added++;
      done++;bar.textContent=`Importing... ${done}/${arr.length}`;
    }catch(e){
      failed++;done++;bar.textContent=`Importing... ${done}/${arr.length}`;
    }
  }
  if(lyricsChanged)LS.set('music_player_lyrics',lyricsStore);
  saveSongs();saveAll();render(currentView);renderPlaylistSidebar();
  bar.style.display='none';
  // Fetch real covers from iTunes for any imported files that had no embedded art.
  backfillLocalCovers();
  if(added)toast(added+(opts.onlyFlac?' FLAC':'')+' song'+(added===1?'':'s')+' added to library');
  if(failed)toast(failed+' file'+(failed===1?'':'s')+' could not be saved');
}
async function readTags(file){
  // ISO-BMFF files (.m4a/.mp4/.aac) keep their tags in moov, which usually sits
  // AFTER the media data, so they take a container walk instead of the prefix
  // read. The sniff also catches an MP4 with a wrong or missing extension.
  if(['m4a','mp4','m4b','aac'].includes(fileExt(file))||await hasFtypHeader(file)){
    const tag=await readMp4TagsFromFile(file);
    if(tag)return tag;
  }
  return readTagsFromPrefix(file);
}
async function hasFtypHeader(file){
  try{return ascii(new Uint8Array(await file.slice(0,12).arrayBuffer()),4,4)==='ftyp';}catch(e){return false;}
}
// Walk the top-level atom chain reading 16-byte headers only, so moov is located
// wherever it sits without pulling a file that may be hundreds of MB into memory.
async function findMp4TopAtom(file,type){
  let off=0;
  for(let guard=0;guard<4096&&off+8<=file.size;guard++){
    const h=new Uint8Array(await file.slice(off,off+16).arrayBuffer());
    if(h.length<8)return null;
    const dv=new DataView(h.buffer,h.byteOffset,h.byteLength);
    let size=dv.getUint32(0,false),header=8;
    if(size===1){
      if(h.length<16)return null;
      size=dv.getUint32(8,false)*4294967296+dv.getUint32(12,false);header=16;
    }else if(size===0)size=file.size-off;
    if(size<header||off+size>file.size)return null;
    if(ascii(h,4,4)===type)return {off,size};
    off+=size;
  }
  return null;
}
// Reads just the moov atom and reuses readM4aTags (©nam/©ART/©alb/©lyr + covr
// artwork). Returns null when the file isn't ISO-BMFF after all, so the caller
// can fall back to the ID3/FLAC prefix reader.
async function readMp4TagsFromFile(file){
  try{
    const moov=await findMp4TopAtom(file,'moov');
    if(!moov||moov.size>96*1024*1024)return null;
    const tag={};
    readM4aTags(new Uint8Array(await file.slice(moov.off,moov.off+moov.size).arrayBuffer()),tag);
    return tag;
  }catch(e){return null;}
}
function readTagsFromPrefix(file){return new Promise(res=>{
  // Parse common ID3 tags plus native FLAC Vorbis comments and picture blocks.
  // Read up to 8 MB for FLAC (metadata blocks with lyrics + embedded art can be large).
  const readSize=fileExt(file)==='flac'?Math.min(file.size,8*1024*1024):(2*1024*1024);
  const r=new FileReader();
  r.onload=()=>{try{
    const buf=new Uint8Array(r.result);const tag={};
    if(ascii(buf,0,4)==='fLaC')readFlacTags(buf,tag);
    else if(ascii(buf,0,3)==='ID3')readId3Tags(buf,tag);
    res(tag);
  }catch(e){res({});}};
  r.onerror=()=>res({});
  r.readAsArrayBuffer(file.slice(0,readSize));
});}
// M4A/MP4: walk moov→udta→meta→ilst and pull ©nam/©ART/©alb/©lyr/covr.
// This is what lets a Wavely-downloaded M4A (word-synced lyrics embedded in
// ©lyr) come back with its lyrics + art intact when re-imported.
function readM4aTags(buf,tag){
  const find=(start,end,type)=>{
    let p=start;
    while(p+8<=end){
      const a=readAtomSize(buf,p);
      if(!a)return null;
      if(a.type===type)return {start:p+a.header,end:p+a.size};
      p+=a.size;
    }
    return null;
  };
  const moov=find(0,buf.length,'moov');if(!moov)return;
  const udta=find(moov.start,moov.end,'udta');if(!udta)return;
  const meta=find(udta.start,udta.end,'meta');if(!meta)return;
  const ilst=find(meta.start+4,meta.end,'ilst');if(!ilst)return; // +4: meta version/flags
  let p=ilst.start;
  while(p+8<=ilst.end){
    const a=readAtomSize(buf,p);
    if(!a)break;
    const d=find(p+a.header,p+a.size,'data');
    if(d){
      const flags=(buf[d.start]<<24)|(buf[d.start+1]<<16)|(buf[d.start+2]<<8)|buf[d.start+3];
      const body=buf.slice(d.start+8,d.end);
      if(a.type==='covr'){
        try{tag.art=new Blob([body],{type:flags===14?'image/png':'image/jpeg'});}catch(e){}
      }else{
        const text=new TextDecoder('utf-8').decode(body).replace(/\0/g,'').trim();
        if(a.type==='©nam')tag.title=text;
        else if(a.type==='©ART')tag.artist=text;
        else if(a.type==='©alb')tag.album=text;
        else if(a.type==='©lyr')tag.lyrics=text;
      }
    }
    p+=a.size;
  }
}
function readId3Tags(buf,tag){
  const majorVer=buf[3];
  const syncsafe=majorVer>=4; // ID3v2.4 uses syncsafe frame sizes; v2.3 uses big-endian
  const size=((buf[6]&0x7f)<<21)|((buf[7]&0x7f)<<14)|((buf[8]&0x7f)<<7)|(buf[9]&0x7f);
  let i=10;
  // Skip extended header if present (flags byte buf[5] bit 0x40) so frame offsets stay correct.
  if(buf[5]&0x40){
    const exLen=syncsafe
      ? ((buf[10]&0x7f)<<21)|((buf[11]&0x7f)<<14)|((buf[12]&0x7f)<<7)|(buf[13]&0x7f)
      : (buf[10]<<24)|(buf[11]<<16)|(buf[12]<<8)|buf[13];
    i=10+exLen;
  }
  const frameSize=(b)=>syncsafe
    ? ((buf[b]&0x7f)<<21)|((buf[b+1]&0x7f)<<14)|((buf[b+2]&0x7f)<<7)|(buf[b+3]&0x7f)
    : (buf[b]<<24)|(buf[b+1]<<16)|(buf[b+2]<<8)|buf[b+3];
  while(i<size+10&&i<buf.length-10){
    const fid=ascii(buf,i,4);
    if(fid==='\0\0\0\0')break;
    const fsize=frameSize(i+4);
    if(fsize<=0||fsize>size||i+10+fsize>buf.length)break;
    const start=i+10;
    if(fid==='TIT2')tag.title=readText(buf,start,fsize);
    else if(fid==='TPE1')tag.artist=readText(buf,start,fsize);
    else if(fid==='TALB')tag.album=readText(buf,start,fsize);
    else if(fid==='TCON')tag.genre=readText(buf,start,fsize);
    else if(fid==='TYER'||fid==='TDRC')tag.year=readText(buf,start,fsize);
    else if(fid==='USLT'){tag.lyrics=readUSLT(buf,start,fsize);}
    else if(fid==='SYLT'){/* synced lyrics: skip plain-text extraction to avoid garbage */}
    else if(fid==='APIC'){const art=readApic(buf,start,fsize);if(art)tag.art=art;}
    i+=10+fsize;
  }
}
function readUSLT(buf,start,fsize){
  try{
    const enc=buf[start]; // 0=latin1, 1=utf16, 2=utf16be, 3=utf8
    // skip lang (3 bytes after encoding)
    let p=start+4;
    const end=start+fsize;
    // skip descriptor (null-terminated string)
    if(enc===1||enc===2){
      while(p+1<end&&!(buf[p]===0&&buf[p+1]===0))p++;
      p+=2;
    }else{
      while(p<end&&buf[p]!==0)p++;
      p++;
    }
    // remaining is the lyrics text
    const bytes=buf.slice(p,end);
    const decoder=enc===1?'utf-16':enc===2?'utf-16be':enc===3?'utf-8':'iso-8859-1';
    return new TextDecoder(decoder).decode(bytes).replace(/\0/g,'').trim();
  }catch(e){return readText(buf,start,fsize);}
}
function readFlacTags(buf,tag){
  let p=4,last=false;
  while(!last&&p+4<buf.length){
    const h=buf[p++];last=!!(h&0x80);const type=h&0x7f;
    const len=(buf[p]<<16)|(buf[p+1]<<8)|buf[p+2];p+=3;
    if(p+len>buf.length)break;
    if(type===4)readVorbisComments(buf,p,len,tag);
    else if(type===6&&!tag.art){const art=readFlacPicture(buf,p,len);if(art)tag.art=art;}
    p+=len;
  }
}
function readVorbisComments(buf,start,len,tag){
  let p=start,end=start+len;
  const le32=()=>{if(p+4>end)return 0;const v=(buf[p]|(buf[p+1]<<8)|(buf[p+2]<<16)|(buf[p+3]<<24))>>>0;p+=4;return v;};
  const vendorLen=le32();if(p+vendorLen>end)return;p+=vendorLen;
  const count=le32();
  for(let i=0;i<count&&p+4<=end;i++){
    const clen=le32();if(!clen||p+clen>end)break;
    const text=utf8(buf,p,clen);p+=clen;
    const eq=text.indexOf('=');if(eq<0)continue;
    const key=text.slice(0,eq).toUpperCase();const value=text.slice(eq+1);
    if(key==='TITLE')tag.title=value.trim();
    else if(key==='ARTIST')tag.artist=tag.artist||value.trim();
    else if(key==='ALBUMARTIST'||key==='PERFORMER'||key==='ALBUM ARTIST'){if(!tag.artist)tag.artist=value.trim();}
    else if(key==='ALBUM')tag.album=value.trim();
    else if(key==='GENRE')tag.genre=value.trim();
    else if(key==='DATE'||key==='YEAR'||key==='ORIGINALDATE')tag.year=tag.year||value.trim().slice(0,4);
    else if(key==='TRACKNUMBER')tag.track=parseInt(value,10)||0;
    // Lyrics: try many common Vorbis comment keys used by tagging tools
    // Priority: synced (LRC) > unsynced > plain
    else if(key==='LYRICS'){
      if(!tag.lyrics)tag.lyrics=value;
    }
    else if(key==='UNSYNCEDLYRICS'||key==='UNSYNCED LYRICS'||key==='UNSYNCED_LYRICS'){
      if(!tag.lyrics)tag.lyrics=value;
    }
    else if(key==='SYNCEDLYRICS'||key==='SYNCED LYRICS'||key==='SYNCED_LYRICS'){
      tag.lyrics=value; // synced overrides unsynced
    }
    // Some tools embed LRC as LYRICS with timestamps already present
    // Also handle the METADATA_BLOCK_PICTURE embedded in Vorbis comments (base64)
    else if(key==='METADATA_BLOCK_PICTURE'&&!tag.art){
      try{
        const bin=atob(value);const picBuf=new Uint8Array(bin.length);
        for(let j=0;j<bin.length;j++)picBuf[j]=bin.charCodeAt(j);
        const art=readFlacPicture(picBuf,0,picBuf.length);if(art)tag.art=art;
      }catch(e){}
    }
  }
}
function readFlacPicture(buf,start,len){try{
  let p=start,end=start+len;
  const be32=()=>{if(p+4>end)return 0;const v=((buf[p]<<24)|(buf[p+1]<<16)|(buf[p+2]<<8)|buf[p+3])>>>0;p+=4;return v;};
  be32();const mimeLen=be32();if(p+mimeLen>end)return null;
  const mime=ascii(buf,p,mimeLen);p+=mimeLen;
  const descLen=be32();p+=descLen+16;
  const dataLen=be32();if(!dataLen||p+dataLen>end)return null;
  const img=buf.slice(p,p+dataLen);const blob=new Blob([img],{type:mime||'image/jpeg'});return blob;
}catch(e){return null;}}
function ascii(buf,start,len){let s='';for(let i=0;i<len&&start+i<buf.length;i++)s+=String.fromCharCode(buf[start+i]);return s;}
function utf8(buf,start,len){try{return new TextDecoder('utf-8').decode(buf.slice(start,start+len)).replace(/\0/g,'').trim();}catch(e){return ascii(buf,start,len).replace(/\0/g,'').trim();}}
function readText(buf,start,size){const enc=buf[start];const bytes=buf.slice(start+1,start+size);
  try{return new TextDecoder(enc===1||enc===2?'utf-16':enc===3?'utf-8':'iso-8859-1').decode(bytes).replace(/\0/g,'').trim();}
  catch(e){return ascii(buf,start+1,size-1).replace(/\0/g,'').trim();}}
function readApic(buf,start,size){try{
  // Bound both NUL scans to the frame — a truncated/corrupt APIC with no NUL
  // would otherwise spin forever (out-of-bounds reads return undefined !== 0).
  const end=Math.min(buf.length,start+size);
  let i=start+1;while(i<end&&buf[i]!==0)i++;if(i>=end)return null;
  const mimeStart=start+1;const mime=String.fromCharCode(...buf.slice(mimeStart,i));i++;i++;//pic type
  while(i<end&&buf[i]!==0)i++;if(i>=end)return null;
  i++;const img=buf.slice(i,end);if(!img.length)return null;
  const blob=new Blob([img],{type:mime||'image/jpeg'});return blob;}catch(e){return null;}}

//=================== SLEEP TIMER ===================
function setSleep(min){if(sleepTimer)clearTimeout(sleepTimer);if(!min){if(sleepEnd)toast('Sleep timer off');sleepEnd=0;return;}
  sleepEnd=Date.now()+min*60000;sleepTimer=setTimeout(()=>{pausePlayback();toast('Sleep timer: paused');},min*60000);
  toast('Sleep timer set: '+min+' min');}

//=================== UTILS ===================
function esc(s){return (s==null?'':String(s)).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
// Safely embed an arbitrary value into a single-quoted JS string inside a double-quoted
// HTML attribute (used by inline onclick handlers). Escapes backslash, ampersand, quote,
// and apostrophe so names like O'Brien or 8" don't break the literal or the attribute.
function jsStr(v){return "'"+String(v==null?'':v).replace(/\\/g,'\\\\').replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/'/g,"\\'")+"'";}
function hashCode(s){let h=0;for(let i=0;i<s.length;i++)h=(h*31+s.charCodeAt(i))&0xffffffff;return Math.abs(h);}
const TOAST_MAX=4;
function toast(msg){
  const host=document.getElementById('toasts');
  if(!host)return;
  // Hard cap: a burst (failing import loop, quota errors) must not pile up nodes.
  while(host.children.length>=TOAST_MAX)host.firstElementChild.remove();
  const t=document.createElement('div');t.className='toast glass';t.textContent=msg;
  host.appendChild(t);
  setTimeout(()=>{t.style.opacity='0';t.style.transition='.3s';setTimeout(()=>t.remove(),300);},3000);
}
function download(name,blob){const a=document.createElement('a');const objUrl=URL.createObjectURL(blob);a.href=objUrl;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(objUrl),4000);}
function doSearch(q){
  if(currentView==='artists'){
    setView('artists',q);
    return;
  }
  if(currentView==='local'){
    setView('local',q);
    return;
  }
  const rs=LS.get('music_player_recent_searches',[]);
  if(q&&!rs.includes(q)){rs.unshift(q);LS.set('music_player_recent_searches',rs.slice(0,8));}
  setView('search',q);
}

let searchSuggestIndex=-1;
function uniqueBy(arr,keyFn){
  const seen=new Set(),out=[];
  arr.forEach(x=>{const k=keyFn(x);if(!k||seen.has(k))return;seen.add(k);out.push(x);});
  return out;
}
function getSearchSuggestions(q){
  q=(q||'').toLowerCase().trim();
  const recent=LS.get('music_player_recent_searches',[]).filter(r=>!q||r.toLowerCase().includes(q)).slice(0,4)
    .map(r=>({type:'search',label:r,sub:'Recent search',value:r,icon:'↵'}));
  if(!q)return recent;
  const songMatches=songs.filter(s=>[s.title,s.artist,s.album].some(x=>String(x||'').toLowerCase().includes(q))).slice(0,5)
    .map(s=>({type:'song',label:s.title,sub:s.artist,value:s.id,art:s.art}));
  const artists=uniqueBy(songs.filter(s=>String(s.artist||'').toLowerCase().includes(q)),s=>s.artist.toLowerCase()).slice(0,3)
    .map(s=>({type:'artist',label:s.artist,sub:'Artist',value:s.artist,icon:'♪'}));
  const albums=uniqueBy(songs.filter(s=>String(s.album||'').toLowerCase().includes(q)),s=>(s.album+'|'+s.artist).toLowerCase()).slice(0,3)
    .map(s=>({type:'album',label:s.album,sub:s.artist,value:s.album+'|'+s.artist,icon:'▣'}));
  return [...recent,...songMatches,...artists,...albums].slice(0,10);
}
function renderSearchSuggestions(q){
  const box=document.getElementById('searchSuggest');if(!box)return;
  const items=getSearchSuggestions(q);
  searchSuggestIndex=-1;
  if(!items.length){hideSearchSuggestions();return;}
  box.innerHTML=items.map((it,i)=>`<div class="search-sug" data-sug-index="${i}" data-type="${it.type}" data-value="${esc(it.value)}" data-label="${esc(it.label)}">
    ${it.art?`<img src="${it.art}" alt="Track artwork">`:`<span class="sug-ico">${esc(it.icon||'⌕')}</span>`}
    <div class="sug-main"><div>${esc(it.label)}</div><div class="sug-sub">${esc(it.sub||'')}</div></div>
    <div class="sug-type">${esc(it.type)}</div>
  </div>`).join('');
  box.classList.add('show');
  box.querySelectorAll('.search-sug').forEach(el=>el.onclick=()=>applySearchSuggestion(el));
}
function hideSearchSuggestions(){
  const box=document.getElementById('searchSuggest');if(box){box.classList.remove('show');box.innerHTML='';}
  searchSuggestIndex=-1;
}
function setActiveSearchSuggestion(idx){
  const box=document.getElementById('searchSuggest');if(!box||!box.classList.contains('show'))return;
  const items=[...box.querySelectorAll('.search-sug')];if(!items.length)return;
  searchSuggestIndex=(idx+items.length)%items.length;
  items.forEach((el,i)=>el.classList.toggle('active',i===searchSuggestIndex));
  items[searchSuggestIndex].scrollIntoView({block:'nearest'});
}
function applySearchSuggestion(el){
  const input=document.getElementById('searchInput');
  const value=el.dataset.value,label=el.dataset.label;
  hideSearchSuggestions();
  if(input)input.value=label||value||'';
  doSearch(value||label||'');
}

//=================== EVENT WIRING ===================
document.getElementById('btnPlay').onclick=togglePlay;
document.getElementById('btnNext').onclick=()=>nextSong(false);
document.getElementById('btnPrev').onclick=prevSong;
document.getElementById('btnShuffle').onclick=()=>{shuffle=!shuffle;saveAll();updatePlayUI();if(shuffle&&currentIndex>=0)shuffleQueue(currentIndex),currentIndex=0,renderQueue();preloadNextSong();toast(shuffle?'Shuffle on':'Shuffle off');};
document.getElementById('btnRepeat').onclick=()=>{repeat=repeat==='off'?'all':repeat==='all'?'one':'off';saveAll();updatePlayUI();preloadNextSong();};
document.getElementById('btnLyrics').onclick=toggleLyrics;
document.getElementById('btnQueue').onclick=()=>{document.getElementById('queueList').classList.toggle('show');};
document.getElementById('btnViz').onclick=openVizPicker;
document.getElementById('btnMute').onclick=()=>{playerMuted=!playerMuted;syncAudioElementLevels();const bm=document.getElementById('btnMute');bm.innerHTML=playerMuted?SVG_MUTED:SVG_VOL;bm.setAttribute('aria-pressed',playerMuted?'true':'false');bm.setAttribute('aria-label',playerMuted?'Unmute':'Mute');};
document.getElementById('btnImport').onclick=()=>document.getElementById('fileInput').click();

// Global keyboard shortcuts — single canonical handler (merged from two conflicting listeners).
// Plain keys: space=play, arrows=seek/volume, m=mute, l=love, f=lyrics, n=next, p=prev, v=visualizer, b=progress style, Esc=close.
// Ctrl/Cmd: arrows=prev/next/vol, l=lyrics, u=shuffle, r=repeat, f=focus search, m=mini-player, e=settings, p=cover provider, ,=settings.
document.addEventListener('keydown',(e)=>{
  const tag=e.target.tagName;
  const inField = tag==='INPUT'||tag==='TEXTAREA'||e.target.isContentEditable;
  if(inField){
    if(e.key==='Escape'){ if(modalBg&&modalBg.classList.contains('show'))closeModal(); else e.target.blur(); }
    return;
  }
  const cmd=e.ctrlKey||e.metaKey;
  if(cmd){
    switch(e.key){
      case 'ArrowRight': e.preventDefault(); nextSong(false); break;
      case 'ArrowLeft': e.preventDefault(); prevSong(); break;
      case 'ArrowUp': e.preventDefault(); setPlayerVolume(Math.min(1,volume+0.1)); break;
      case 'ArrowDown': e.preventDefault(); setPlayerVolume(Math.max(0,volume-0.1)); break;
      case 'l': e.preventDefault(); toggleLyrics(); break;
      case 'v': e.preventDefault(); toggleLyricsVizPref(); break;
      case 'u': e.preventDefault(); document.getElementById('btnShuffle').click(); break;
      case 'r': e.preventDefault(); document.getElementById('btnRepeat').click(); break;
      case 'f': e.preventDefault(); document.getElementById('searchInput').focus(); break;
      case 'm': e.preventDefault(); mp.classList.toggle('show'); break;
      case 'e': e.preventDefault(); openSettings(true); break;
      case 'p': e.preventDefault(); cycleCoverProvider(); break;
      case ',': e.preventDefault(); openSettings(); break;
    }
    return;
  }
  switch(e.key){
    case ' ':
      if(e.target.closest('button,[role="button"]'))return;
      e.preventDefault(); togglePlay(); break;
    case 'ArrowRight': e.preventDefault(); if(audio.duration)audio.currentTime=Math.min(audio.duration,audio.currentTime+5); break;
    case 'ArrowLeft': e.preventDefault(); if(audio.duration)audio.currentTime=Math.max(0,audio.currentTime-5); break;
    case 'ArrowUp': e.preventDefault(); setPlayerVolume(Math.min(1,volume+0.05)); break;
    case 'ArrowDown': e.preventDefault(); setPlayerVolume(Math.max(0,volume-0.05)); break;
    case 'm': case 'M': document.getElementById('btnMute').click(); break;
    case 'l': case 'L': if(queue[currentIndex])toggleLove(queue[currentIndex]); break;
    case 'f': case 'F': toggleLyrics(); break;
    case 'n': case 'N': nextSong(false); break;
    case 'p': case 'P': prevSong(); break;
    case 'v': case 'V': cycleVisualizer(e.shiftKey?-1:1); break;
    case 't': case 'T':
      // Lyrics-view control: don't silently mutate the font while browsing the library.
      if(document.getElementById('lyricsView').classList.contains('show')){
        prefs.lyrFont=(prefs.lyrFont+1)%LYR_FONTS.length; saveAll(); applyLyricsFont();
        toast('Font: '+LYR_FONTS[prefs.lyrFont].name);
      } break;
    case 'd': case 'D':
      if(document.getElementById('lyricsView').classList.contains('show'))downloadSongWithLyrics();
      break;
    case 'c': case 'C':
      if(document.getElementById('lyricsView').classList.contains('show')){
        // 3-way layout cycle: 0 normal -> 1 lyrics only -> 2 cover only -> 0
        prefs.lyrLayout=((prefs.lyrLayout|0)+1)%3; saveAll(); applyLyricsToggles();
        requestAnimationFrame(()=>fitLyricsText({force:true})); // column width changed
      } break;
    case 'b': case 'B': cycleProgressBar(e.shiftKey?-1:1); break;
    case 'Escape': {
      // Close only the TOPMOST layer per press: modal > context menu > lyrics view.
      const mb=document.getElementById('modalBg');
      if(mb&&mb.classList.contains('show')){closeModal();break;}
      if(ctx&&ctx.classList.contains('show')){hideCtx();break;}
      if(document.getElementById('lyricsView').classList.contains('show'))toggleLyrics();
      break;
    }
  }
});
// Slider keyboard: Enter/Space activates role="button" spans (hearts, np actions).
document.querySelectorAll('[role="button"]').forEach(el=>{
  el.addEventListener('keydown',ev=>{ if(ev.key==='Enter'||ev.key===' '){ev.preventDefault();el.click();} });
});
document.querySelectorAll('[data-window-action]').forEach(el=>{
  el.onclick=async()=>{
    await window.wavelyDesktop?.windowControl(el.dataset.windowAction);
    setTimeout(syncDesktopWindowState,80);
  };
});
(function bindDesktopTitlebarDrag(){
  if(!isDesktopShell)return;
  const titlebar=document.getElementById('titlebar');
  if(!titlebar)return;
  let dragging=false;
  const isInteractive=target=>!!target.closest('button,input,select,textarea,a,.title-right,#searchWrap,.window-orbit,[data-window-action]');
  titlebar.addEventListener('dblclick',e=>{
    if(isInteractive(e.target))return;
    e.preventDefault();
    e.stopPropagation();
    window.wavelyDesktop.windowControl('maximize').finally(()=>setTimeout(syncDesktopWindowState,80));
  },true);
  titlebar.addEventListener('mousedown',e=>{
    if(e.button!==0||e.detail>1||isInteractive(e.target))return;
    dragging=true;
    window.wavelyDesktop.startWindowDrag();
    e.preventDefault();
  });
  document.addEventListener('mousemove',()=>{
    if(dragging)window.wavelyDesktop.moveWindowDrag();
  });
  document.addEventListener('mouseup',()=>{
    if(!dragging)return;
    dragging=false;
    window.wavelyDesktop.endWindowDrag();
  });
  window.addEventListener('blur',()=>{
    if(!dragging)return;
    dragging=false;
    window.wavelyDesktop.endWindowDrag();
  });
})();
document.getElementById('btnSettings').onclick=()=>openSettings();
document.getElementById('btnStats').onclick=()=>setView('stats');
document.getElementById('btnHelp').onclick=openHelp;

document.getElementById('fileInput').onchange=e=>{handleFiles(e.target.files);e.target.value='';};
document.getElementById('npHeart').onclick=()=>toggleLove(queue[currentIndex],document.getElementById('npHeart'));
document.getElementById('pbHeart').onclick=()=>toggleLove(queue[currentIndex],document.getElementById('pbHeart'));
document.getElementById('npArtist').onclick=()=>{const s=currentSong();if(s)setView('artist',s.artist);};
document.getElementById('npInfo').onclick=()=>{if(queue[currentIndex])openInfoModal(queue[currentIndex]);};
document.getElementById('npAddPlaylist').onclick=()=>openSongPlaylistModal(queue[currentIndex]);
document.getElementById('npShare').onclick=()=>{navigator.clipboard?.writeText('song://'+queue[currentIndex]);toast('Link copied');};
document.getElementById('newPlaylistBtn').onclick=e=>{e.stopPropagation();createPlaylistFromPrompt();};

// progress scrubbing
const prog=document.getElementById('progress');
function scrub(e){const r=prog.getBoundingClientRect();const pct=Math.max(0,Math.min(1,(e.clientX-r.left)/r.width));if(audio.duration)audio.currentTime=pct*audio.duration;}
// Pointer events so dragging works with touch and pen too, not just a mouse.
let scrubbing=false;
prog.style.touchAction='none';
prog.addEventListener('pointerdown',e=>{scrubbing=true;scrub(e);});
document.addEventListener('pointermove',e=>{if(scrubbing)scrub(e);});
document.addEventListener('pointerup',()=>scrubbing=false);
document.addEventListener('pointercancel',()=>scrubbing=false);

// volume
const volEl=document.getElementById('vol');
function setVol(e){const r=volEl.getBoundingClientRect();const pct=Math.max(0,Math.min(1,(e.clientX-r.left)/r.width));setPlayerVolume(pct);}
let volDrag=false;
volEl.style.touchAction='none';
volEl.addEventListener('pointerdown',e=>{volDrag=true;setVol(e);});
document.addEventListener('pointermove',e=>{if(volDrag)setVol(e);});
document.addEventListener('pointerup',()=>volDrag=false);
document.addEventListener('pointercancel',()=>volDrag=false);
volEl.addEventListener('wheel',e=>{e.preventDefault();setPlayerVolume(volume+(e.deltaY<0?0.05:-0.05));});

// sidebar nav
document.querySelectorAll('.side-item[data-view]').forEach(it=>it.onclick=()=>setView(it.dataset.view));
document.querySelectorAll('.side-head').forEach(h=>h.onclick=e=>{if(e.target.id==='newPlaylistBtn')return;h.parentElement.classList.toggle('collapsed');saveSidebar();});
function saveSidebar(){const st={};document.querySelectorAll('.side-group').forEach(g=>st[g.dataset.group]=g.classList.contains('collapsed'));
  LS.set('music_player_sidebar_state',{collapsed:st,width:parseInt(getComputedStyle(document.documentElement).getPropertyValue('--sidebar-w'))});}

// sidebar resize
const sd=document.getElementById('sideDivider');let resizing=false;
sd.onmousedown=()=>{resizing=true;document.body.style.cursor='col-resize';};
document.addEventListener('mousemove',e=>{if(resizing){const w=Math.max(180,Math.min(320,e.clientX));document.documentElement.style.setProperty('--sidebar-w',w+'px');}});
document.addEventListener('mouseup',()=>{if(resizing){resizing=false;document.body.style.cursor='';saveSidebar();}});

// search
let searchTimer;
document.getElementById('searchInput').oninput=e=>{
  clearTimeout(searchTimer);
  const q=e.target.value;
  hideSearchSuggestions(); // suggestions popup disabled — search runs directly
  searchTimer=setTimeout(()=>{
    if(currentView==='artists'){
      setView('artists',q);
      return;
    }
    // On the Local Files tab, search filters local files instead of going online.
    if(currentView==='local'){
      setView('local',q);
      return;
    }
    if(q)setView('search',q);
  },250);
};
document.getElementById('searchInput').onkeydown=e=>{
  const box=document.getElementById('searchSuggest');
  if(box&&box.classList.contains('show')){
    if(e.key==='ArrowDown'){e.preventDefault();setActiveSearchSuggestion(searchSuggestIndex+1);return;}
    if(e.key==='ArrowUp'){e.preventDefault();setActiveSearchSuggestion(searchSuggestIndex-1);return;}
    if(e.key==='Enter'&&searchSuggestIndex>=0){
      e.preventDefault();
      const active=box.querySelector('.search-sug.active');
      if(active){applySearchSuggestion(active);return;}
    }
    if(e.key==='Escape'){hideSearchSuggestions();return;}
  }
  if(e.key==='Enter'){hideSearchSuggestions();doSearch(e.target.value);}
};
document.getElementById('searchInput').addEventListener('blur',()=>setTimeout(hideSearchSuggestions,200));

// mini player
const mp=document.getElementById('miniPlayer');
document.getElementById('btnMini').onclick=()=>openExternalMiniPlayer();
document.getElementById('mpPlay').onclick=togglePlay;
document.getElementById('mpNext').onclick=()=>nextSong(false);
document.getElementById('mpPrev').onclick=prevSong;
mp.ondblclick=()=>mp.classList.remove('show');
let mpDrag=false,mpOff={x:0,y:0};
mp.addEventListener('mousedown',e=>{if(e.target.tagName==='BUTTON')return;mpDrag=true;mpOff.x=e.clientX-mp.offsetLeft;mpOff.y=e.clientY-mp.offsetTop;});
document.addEventListener('mousemove',e=>{if(mpDrag){mp.style.left=(e.clientX-mpOff.x)+'px';mp.style.top=(e.clientY-mpOff.y)+'px';}});
document.addEventListener('mouseup',()=>mpDrag=false);

// drag drop import
function isFileDrag(e){
  return [...(e.dataTransfer?.types||[])].includes('Files');
}
['dragover','dragenter'].forEach(ev=>document.addEventListener(ev,e=>{
  if(!isFileDrag(e))return;
  e.preventDefault();
  document.getElementById('dropOverlay').classList.add('show');
}));
['dragleave','drop'].forEach(ev=>document.addEventListener(ev,e=>{
  if(!isFileDrag(e))return;
  e.preventDefault();
  // Hide on drop, or when the drag actually leaves the window (any edge / Esc-cancel).
  if(ev==='drop'||!e.relatedTarget&&(e.clientX<=0||e.clientY<=0||e.clientX>=innerWidth||e.clientY>=innerHeight||(e.clientX===0&&e.clientY===0)))
    document.getElementById('dropOverlay').classList.remove('show');
}));
document.addEventListener('dragend',()=>document.getElementById('dropOverlay').classList.remove('show'));
document.addEventListener('drop',e=>{
  if(!isFileDrag(e))return;
  e.preventDefault();
  document.getElementById('dropOverlay').classList.remove('show');
  if(e.dataTransfer.files.length)handleFiles(e.dataTransfer.files);
});

// (Global keyboard shortcuts are now handled by the single canonical listener in EVENT WIRING.)

// notification API on song change
function notify(s){if(prefs.notify&&Notification.permission==='granted')new Notification(s.title,{body:s.artist});}

// Save full playback session — called from timeupdate, beforeunload, and visibilitychange.
// Throttled: timeupdate fires ~4x/sec and each save serialises the whole queue.
let _npSaveLast=0;
function saveNowPlayingState(force=false){
  if(!queue[currentIndex])return;
  const _now=Date.now();
  if(!force&&_now-_npSaveLast<3000)return;
  _npSaveLast=_now;
  LS.set('music_player_now_playing',{
    songId:queue[currentIndex],
    position:audio.currentTime||0,
    wasPlaying:isPlaying,
    queue:queue.slice(),
    currentIndex
  });
}
// Pause visualizer when tab hidden to save CPU/battery
document.addEventListener('visibilitychange',()=>{
  if(document.visibilityState==='hidden'){
    saveNowPlayingState(true);
    saveAllImmediate();
  }
});
window.addEventListener('beforeunload',()=>{
  saveNowPlayingState(true);
  saveAllImmediate();
});

//=================== INIT ===================
async function init(){
  try{ await openDB(); }catch(e){ console.error('[init] openDB failed',e); toast('Storage unavailable — some features may not persist'); }
  // Reset stale/broken Saavn API base URLs from previous versions
  const storedBases=LS.get('saavn_bases',null);
  if(storedBases){
    // Remove dead endpoints (saavn.dev DNS no longer resolves)
    const cleaned=storedBases.filter(b=>!b.includes('saavn.dev'));
    if(!cleaned.some(b=>b.includes('jiosaavn-api-ten-beryl')))cleaned.unshift('https://jiosaavn-api-ten-beryl.vercel.app/api');
    if(cleaned.length!==storedBases.length||!storedBases.some(b=>b.includes('jiosaavn-api-ten-beryl'))){
      SAAVN_BASES=cleaned;LS.set('saavn_bases',cleaned.length?cleaned:null);
    }
  }
  try{ await seedDemo(); }catch(e){ console.error('[init] seedDemo failed',e); }
  // restore sidebar
  const ss=LS.get('music_player_sidebar_state',null);
  if(ss){if(ss.width)document.documentElement.style.setProperty('--sidebar-w',ss.width+'px');
    if(ss.collapsed)document.querySelectorAll('.side-group').forEach(g=>{if(ss.collapsed[g.dataset.group])g.classList.add('collapsed');});}
  document.getElementById('volFill').style.width=volume*100+'%';
  vc.style.opacity=(prefs.vizOpacity||35)/100;
  document.documentElement.style.setProperty('--np-w','300px');
  renderPlaylistSidebar();
  setView(currentView);
  renderQueue();
  updatePlayUI();
  // restore now playing and auto-resume
  const np=LS.get('music_player_now_playing',null);
  let autoResumePending=false;
  if(np&&np.songId&&getSongById(np.songId)){
    const s=getSongById(np.songId);
    // Restore the full queue so next/prev work as they did before close
    if(Array.isArray(np.queue)&&np.queue.length&&np.queue.every(id=>getSongById(id))){
      queue=np.queue.slice();
      currentIndex=(typeof np.currentIndex==='number'&&np.currentIndex<queue.length)?np.currentIndex:queue.indexOf(np.songId);
      if(currentIndex<0)currentIndex=0;
    }else{
      if(!queue.includes(np.songId))queue.push(np.songId);
      currentIndex=queue.indexOf(np.songId);
    }
    updateNowPlaying(s);updateColorsFromArt(s.art);
    // Load audio at saved position. Only auto-resume if it was playing before.
    loadSongIntoAudio(s,np.position).then(ok=>{
      if(!ok){isPlaying=false;updatePlayUI();return;}
      preloadNextSong();
      if(!np.wasPlaying){
        isPlaying=false;updatePlayUI();
        return;
      }
      initAudioGraph();
      startAudioElement(audio,s).then(ok=>{
        if(!ok)return;
        isPlaying=true;
        updatePlayUI();
      }).catch(()=>{
        // Browser blocked autoplay — show resume prompt
        autoResumePending=true;
        const banner=document.createElement('div');
        banner.id='autoResumeBanner';
        banner.innerHTML=`<div style="position:fixed;top:60px;left:50%;transform:translateX(-50%);z-index:400;
          background:rgba(10,10,14,0.92);backdrop-filter:blur(20px);border:1px solid rgba(255,255,255,0.15);
          color:#fff;padding:14px 26px;border-radius:14px;font-size:14px;font-weight:600;cursor:pointer;
          box-shadow:0 12px 40px rgba(0,0,0,.5);display:flex;align-items:center;gap:10px;">
          <span>⏸ Last played: ${esc(s.title)}</span>
          <span style="opacity:.75">— click to resume</span></div>`;
        document.body.appendChild(banner);
        banner.onclick=()=>{
          startAudioElement(audio,s).then(ok=>{
            if(!ok)return;
            isPlaying=true;updatePlayUI();banner.remove();
          }).catch(()=>{});
        };
      });
    });
  }else if(songs.length){
    const s=songs[0];document.getElementById('npArt').src=s.art;document.getElementById('pbArt').src=s.art;
    updateColorsFromArt(s.art);
  }

  // Mobile Bottom Navigation Click Handling
  document.querySelectorAll('.mob-nav-btn').forEach(btn => {
    btn.onclick = () => {
      const view = btn.dataset.view;
      if (view === 'search-trigger') {
        const searchInput = document.getElementById('searchInput');
        if (searchInput) {
          searchInput.focus();
          setView('search', searchInput.value || '');
        }
      } else if (btn.id === 'mobBtnSettings') {
        if (typeof openSettings === 'function') openSettings();
        return; // Settings is a modal overlay, don't change active view tab style
      } else if (view) {
        setView(view);
      }
      document.querySelectorAll('.mob-nav-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
    };
  });

  // Mobile Mini Player: Clicking track info opens Fullscreen Lyrics view
  const pbLeft = document.querySelector('.pb-left');
  if (pbLeft) {
    pbLeft.onclick = () => {
      if (window.innerWidth <= 768) {
        toggleLyrics();
      }
    };
  }
  drawProgressCanvas();
}
init();

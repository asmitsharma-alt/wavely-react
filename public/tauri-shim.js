(function(){
  if(window.wavelyDesktop||!window.__TAURI__||!window.__TAURI__.window)return;
  const W=window.__TAURI__.window;
  // Tauri v2 exposes getCurrentWindow(); older betas used getCurrent().
  const appWindow=(W.getCurrentWindow||W.getCurrent).call(W);
  const noop=()=>Promise.resolve();
  window.wavelyDesktop={
    isElectron:true, // reuse the app's existing desktop-shell code paths
    windowControl(action){
      if(action==='minimize')return appWindow.minimize();
      if(action==='maximize')return appWindow.toggleMaximize();
      if(action==='close')return appWindow.close();
      return noop();
    },
    isWindowMaximized(){return appWindow.isMaximized();},
    // Tauri's startDragging() runs the whole OS drag loop, so move/end are no-ops.
    startWindowDrag(){return appWindow.startDragging();},
    moveWindowDrag:noop,
    endWindowDrag:noop,
    setGlassSettings:noop,
    fetchJson(url){return fetch(url).then(r=>r.json());}
  };
})();

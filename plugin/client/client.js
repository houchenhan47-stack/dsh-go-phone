window.__ModuleLoader__.load({ id: "dsh-go-phone", factory: (require) => {
  var module = { exports: {} };
  var exports = module.exports;
  var React = require("react");
  var ReactDOM = require("react-dom");
  var h = React.createElement;
  var useEffect = React.useEffect;
  var useState = React.useState;
  var useRef = React.useRef;

  var PANEL_ID = "phone-bridge";
  var STYLE_ID = "dsh-go-phone-style-v2";
  var bridgeConnection = null;

  var CSS = [
    ".gp-root{--gp-mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;--gp-text:var(--dsw-alias-label-primary,#f9fafb);--gp-surface:var(--dsw-alias-bg-layer-1,#232324);--gp-surface-2:var(--dsw-alias-bg-layer-2,#2c2c2e);--gp-border:var(--dsw-alias-border-l1,#ffffff0f);--gp-border-2:var(--dsw-alias-border-l2,#ffffff1f);--gp-muted:color-mix(in srgb,var(--gp-text) 55%,transparent);--gp-faint:color-mix(in srgb,var(--gp-text) 38%,transparent);--gp-success:var(--dsw-alias-state-success-primary,#22c55e);--gp-danger:var(--dsw-alias-state-error-primary,#f25a5a);--gp-hover:var(--dsw-alias-interactive-bg-hover,#ffffff14);width:100%;height:100%;overflow-y:auto;box-sizing:border-box;padding:24px 28px 40px;color:var(--gp-text);font-family:var(--dsh-font-family-text-default,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif);-webkit-font-smoothing:antialiased}",
    ".gp-inner{width:100%;max-width:1080px;margin:0 auto}",
    ".gp-hero{display:flex;align-items:flex-start;gap:14px;margin-bottom:18px}",
    ".gp-hero-icon{width:42px;height:42px;flex:none;border-radius:12px;display:flex;align-items:center;justify-content:center;border:1px solid var(--gp-border-2);background:radial-gradient(120% 120% at 20% 0%,color-mix(in srgb,var(--gp-text) 13%,transparent),transparent 62%),var(--gp-surface);box-shadow:0 1px 0 color-mix(in srgb,var(--gp-text) 6%,transparent) inset}",
    ".gp-hero-text{min-width:0;flex:1}",
    ".gp-title-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}",
    ".gp-title{margin:0;font-size:21px;line-height:1.3;font-weight:650;letter-spacing:-.015em}",
    ".gp-subtitle{margin:6px 0 0;font-size:12px;line-height:1.6;color:var(--gp-muted);max-width:740px}",
    ".gp-hero-actions{display:flex;align-items:center;gap:8px;flex:none;padding-top:2px}",
    ".gp-card{background:linear-gradient(180deg,color-mix(in srgb,var(--gp-text) 3%,var(--gp-surface)),var(--gp-surface));border:1px solid var(--gp-border);border-radius:16px;padding:16px 17px 15px;box-shadow:0 1px 0 color-mix(in srgb,var(--gp-text) 4%,transparent) inset,0 10px 30px rgba(0,0,0,.14);min-width:0}",
    ".gp-card-head{display:flex;align-items:center;gap:8px;margin-bottom:14px;min-height:22px}",
    ".gp-card-icon{color:var(--gp-muted);display:flex;align-items:center}",
    ".gp-card-title{font-size:13.5px;font-weight:600;letter-spacing:.01em}",
    ".gp-card-actions{margin-left:auto;display:flex;align-items:center;gap:8px}",
    ".gp-card-body{min-width:0}",
    ".gp-columns{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,1fr);gap:16px;align-items:stretch;margin-bottom:16px}",
    ".gp-stack{display:flex;flex-direction:column;gap:16px;min-width:0}",
    ".gp-stack-fill{height:100%}",
    ".gp-file-drop{display:flex;flex-direction:column;flex:1 1 auto;min-width:0}",
    ".gp-file-drop>.gp-card{flex:1 1 auto;display:flex;flex-direction:column}",
    ".gp-file-drop .gp-card-body{flex:1 1 auto;display:flex;flex-direction:column;gap:10px}",
    ".gp-file-drop .gp-hint{margin-bottom:0}",
    ".gp-dropzone{position:relative;overflow:hidden;flex:1 1 auto;min-height:96px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;border:1px dashed var(--gp-border-2);border-radius:12px;background:color-mix(in srgb,var(--gp-text) 2.5%,transparent);padding:14px 10px;text-align:center;transition:border-color .15s,background .15s}",
    ".gp-drop-lock{position:absolute;inset:0;z-index:5;display:flex;align-items:center;justify-content:center;background:#08090ccc;border-radius:12px;pointer-events:auto;cursor:progress}",
    ".gp-drop-progress{position:relative;width:148px;height:148px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:#08090cb8;box-shadow:0 0 0 1px #ffffff26,0 12px 34px #00000066}",
    ".gp-drop-progress svg{position:absolute;inset:0;width:100%;height:100%;transform:rotate(-90deg)}",
    ".gp-drop-progress .gp-ring-bg{fill:none;stroke:#ffffff2e;stroke-width:7}",
    ".gp-drop-progress .gp-ring-fg{fill:none;stroke:#fff;stroke-width:7;stroke-linecap:round;transition:stroke-dashoffset .2s linear}",
    ".gp-drop-progress-text{position:relative;z-index:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;color:#fff;pointer-events:none}",
    ".gp-drop-percent{font-size:20px;font-weight:700;line-height:1.1;letter-spacing:-.02em}",
    ".gp-drop-currentName{max-width:104px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:10px;line-height:1.3;color:#ffffffb8}",
    ".gp-file-drop.is-drag .gp-dropzone{border-color:color-mix(in srgb,var(--dsw-alias-button-primary-fill,#f9fafb) 55%,transparent);background:color-mix(in srgb,var(--dsw-alias-button-primary-fill,#f9fafb) 8%,transparent)}",
    ".gp-dropzone-title{font-size:12.5px;font-weight:600}",
    ".gp-dropzone-sub{font-size:11px;line-height:1.5;color:var(--gp-muted)}",
    ".gp-file-drop .gp-token-row .gp-btn{flex:1 1 120px}",
    ".gp-badge{display:inline-flex;align-items:center;gap:6px;height:23px;padding:0 9px;border-radius:999px;font-size:11.5px;font-weight:550;line-height:1;border:1px solid transparent;white-space:nowrap}",
    ".gp-badge-on{color:var(--gp-success);background:color-mix(in srgb,var(--gp-success) 12%,transparent);border-color:color-mix(in srgb,var(--gp-success) 26%,transparent)}",
    ".gp-badge-off{color:var(--gp-muted);background:color-mix(in srgb,var(--gp-text) 6%,transparent);border-color:var(--gp-border-2)}",
    ".gp-dot{width:6px;height:6px;border-radius:50%;background:currentColor;flex:none}",
    ".gp-badge-on .gp-dot{animation:gp-pulse 2.6s ease-out infinite}",
    ".gp-device{display:flex;align-items:center;gap:12px;padding:12px;border:1px solid var(--gp-border);border-radius:13px;background:color-mix(in srgb,var(--gp-text) 3.5%,transparent);margin-bottom:13px}",
    ".gp-device-avatar{width:42px;height:42px;flex:none;border-radius:12px;display:flex;align-items:center;justify-content:center;background:var(--gp-surface-2);border:1px solid var(--gp-border);color:var(--gp-muted)}",
    ".gp-device-avatar.is-on{color:var(--gp-success);background:color-mix(in srgb,var(--gp-success) 10%,transparent);border-color:color-mix(in srgb,var(--gp-success) 22%,transparent)}",
    ".gp-device-info{min-width:0}",
    ".gp-device-name{font-size:14px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
    ".gp-device-sub{font-size:11.5px;color:var(--gp-muted);margin-top:3px;line-height:1.5}",
    ".gp-meta{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:1px;background:var(--gp-border);border:1px solid var(--gp-border);border-radius:12px;overflow:hidden}",
    ".gp-meta-cell{background:color-mix(in srgb,var(--gp-text) 3%,var(--gp-surface));padding:9px 11px;min-width:0}",
    ".gp-meta-label{font-size:10.5px;color:var(--gp-faint);margin-bottom:3px;letter-spacing:.02em}",
    ".gp-meta-value{font-size:12px;line-height:1.5;color:color-mix(in srgb,var(--gp-text) 88%,transparent);word-break:break-all}",
    ".gp-mono{font-family:var(--gp-mono);font-size:11px;letter-spacing:.01em}",
    ".gp-device-foot{display:flex;align-items:center;gap:10px;margin-top:13px}",
    ".gp-device-hint{display:flex;align-items:center;gap:5px;font-size:11px;color:var(--gp-faint);min-width:0}",
    ".gp-device-foot .gp-btn{margin-left:auto}",
    ".gp-btn{appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:7px 11px;border-radius:9px;border:1px solid var(--gp-border-2);background:transparent;color:var(--gp-text);font:inherit;font-size:12px;font-weight:500;line-height:1.1;cursor:pointer;white-space:nowrap;transition:background .15s,border-color .15s,color .15s,opacity .15s}",
    ".gp-btn:hover:not(:disabled){background:var(--gp-hover)}",
    ".gp-btn:active:not(:disabled){transform:translateY(.5px)}",
    ".gp-btn:disabled{opacity:.42;cursor:not-allowed}",
    ".gp-btn-primary{background:var(--dsw-alias-button-primary-fill,#f9fafb);border-color:transparent;color:var(--dsw-alias-label-primary-foreground,#0f1115);font-weight:600}",
    ".gp-btn-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover,#ebeef2)}",
    ".gp-btn-danger:hover:not(:disabled){color:var(--gp-danger);border-color:color-mix(in srgb,var(--gp-danger) 34%,transparent);background:color-mix(in srgb,var(--gp-danger) 10%,transparent)}",
    ".gp-icon-btn{width:34px;padding:0;height:34px;flex:none;color:var(--gp-muted)}",
    ".gp-icon-btn:hover:not(:disabled){color:var(--gp-text)}",
    ".gp-hint{margin:0 0 11px;font-size:11.5px;line-height:1.65;color:var(--gp-muted)}",
    ".gp-token-row{display:flex;align-items:center;gap:7px;flex-wrap:wrap}",
    ".gp-input{flex:1 1 150px;min-width:0;width:100%;padding:9px 11px;border-radius:10px;border:1px solid var(--gp-border-2);background:color-mix(in srgb,var(--gp-text) 4%,transparent);color:var(--gp-text);font-family:var(--gp-mono);font-size:12.5px;letter-spacing:.04em;outline:none;transition:border-color .15s,box-shadow .15s}",
    ".gp-input::placeholder{color:var(--gp-faint);letter-spacing:0}",
    ".gp-input:focus{border-color:color-mix(in srgb,var(--gp-text) 34%,transparent);box-shadow:0 0 0 3px color-mix(in srgb,var(--gp-text) 8%,transparent)}",
    ".gp-token-actions{display:flex;align-items:center;gap:8px;margin-top:10px;flex-wrap:wrap}",
    ".gp-spacer{flex:1}",
    ".gp-copy-pair{margin-top:10px;width:100%;justify-content:center}",
    ".gp-note{display:flex;align-items:flex-start;gap:8px;margin-top:13px;padding:9px 10px;border-radius:10px;border:1px solid var(--gp-border);background:color-mix(in srgb,var(--gp-text) 3.5%,transparent);font-size:11px;line-height:1.6;color:var(--gp-muted)}",
    ".gp-note svg{flex:none;margin-top:1px}",
    ".gp-banner{display:flex;align-items:flex-start;gap:8px;padding:9px 11px;margin-bottom:13px;border-radius:10px;font-size:12px;line-height:1.55;border:1px solid}",
    ".gp-banner svg{flex:none;margin-top:1px}",
    ".gp-banner-err{color:var(--gp-danger);background:color-mix(in srgb,var(--gp-danger) 9%,transparent);border-color:color-mix(in srgb,var(--gp-danger) 22%,transparent)}",
    ".gp-banner-ok{color:var(--gp-success);background:color-mix(in srgb,var(--gp-success) 9%,transparent);border-color:color-mix(in srgb,var(--gp-success) 22%,transparent)}",
    ".gp-audit-list{max-height:360px;overflow-y:auto;margin:0 -6px;padding:0 6px}",
    ".gp-audit-row{display:flex;align-items:flex-start;gap:10px;padding:10px 2px;border-top:1px solid var(--gp-border)}",
    ".gp-audit-row:first-child{border-top:none}",
    ".gp-audit-icon{width:27px;height:27px;flex:none;border-radius:8px;display:flex;align-items:center;justify-content:center;background:color-mix(in srgb,var(--gp-text) 6%,transparent);color:var(--gp-muted);border:1px solid var(--gp-border)}",
    ".gp-audit-icon.ok{color:var(--gp-success);background:color-mix(in srgb,var(--gp-success) 10%,transparent);border-color:color-mix(in srgb,var(--gp-success) 20%,transparent)}",
    ".gp-audit-icon.err{color:var(--gp-danger);background:color-mix(in srgb,var(--gp-danger) 10%,transparent);border-color:color-mix(in srgb,var(--gp-danger) 20%,transparent)}",
    ".gp-audit-main{flex:1;min-width:0}",
    ".gp-audit-top{display:flex;align-items:baseline;justify-content:space-between;gap:12px}",
    ".gp-audit-title{font-size:12.5px;font-weight:550}",
    ".gp-audit-time{font-size:10.5px;color:var(--gp-faint);white-space:nowrap;font-family:var(--gp-mono)}",
    ".gp-audit-cmd{margin-top:5px;padding:6px 8px;border-radius:7px;background:color-mix(in srgb,var(--gp-text) 4.5%,transparent);border:1px solid var(--gp-border);font-family:var(--gp-mono);font-size:10.5px;line-height:1.55;color:color-mix(in srgb,var(--gp-text) 78%,transparent);white-space:pre-wrap;word-break:break-all;max-height:68px;overflow:hidden}",
    ".gp-audit-chips{display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin-top:5px}",
    ".gp-chip{font-size:10px;font-family:var(--gp-mono);padding:2px 6px;border-radius:5px;background:color-mix(in srgb,var(--gp-text) 6%,transparent);border:1px solid var(--gp-border);color:var(--gp-muted)}",
    ".gp-chip.ok{color:var(--gp-success);border-color:color-mix(in srgb,var(--gp-success) 22%,transparent);background:color-mix(in srgb,var(--gp-success) 8%,transparent)}",
    ".gp-chip.err{color:var(--gp-danger);border-color:color-mix(in srgb,var(--gp-danger) 22%,transparent);background:color-mix(in srgb,var(--gp-danger) 8%,transparent)}",
    ".gp-count{font-size:10.5px;color:var(--gp-faint);white-space:nowrap}",
    ".gp-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:9px;padding:28px 0 24px;text-align:center}",
    ".gp-empty-icon{width:40px;height:40px;border-radius:12px;display:flex;align-items:center;justify-content:center;border:1px solid var(--gp-border);background:color-mix(in srgb,var(--gp-text) 4%,transparent);color:var(--gp-faint)}",
    ".gp-empty-title{font-size:12px;color:var(--gp-muted)}",
    ".gp-empty-sub{font-size:11px;color:var(--gp-faint);max-width:320px;line-height:1.6}",
    ".gp-root::-webkit-scrollbar,.gp-audit-list::-webkit-scrollbar{width:9px}",
    ".gp-root::-webkit-scrollbar-thumb,.gp-audit-list::-webkit-scrollbar-thumb{background:color-mix(in srgb,var(--gp-text) 14%,transparent);border-radius:99px;border:2px solid transparent;background-clip:content-box}",
    ".gp-root::-webkit-scrollbar-track,.gp-audit-list::-webkit-scrollbar-track{background:transparent}",
    "@keyframes gp-pulse{0%{box-shadow:0 0 0 0 color-mix(in srgb,var(--gp-success) 42%,transparent)}70%{box-shadow:0 0 0 5px transparent}100%{box-shadow:0 0 0 0 transparent}}",
    "@keyframes gp-spin{to{transform:rotate(360deg)}}",
    ".gp-spin{animation:gp-spin .8s linear infinite}",
    ".gp-device-channel{display:inline-flex;align-items:center;height:19px;padding:0 7px;margin-right:7px;border-radius:6px;font-size:10.5px;font-weight:600;letter-spacing:.02em;color:var(--gp-muted);background:color-mix(in srgb,var(--gp-text) 7%,transparent);border:1px solid var(--gp-border-2)}",
    ".gp-device-channel.is-ksu{color:var(--gp-success);background:color-mix(in srgb,var(--gp-success) 12%,transparent);border-color:color-mix(in srgb,var(--gp-success) 26%,transparent)}",
    ".gp-ksu-state{display:flex;align-items:center;gap:10px;margin-bottom:12px;flex-wrap:wrap}",
    ".gp-ksu-hint{font-size:11.5px;color:var(--gp-faint)}",
    ".gp-ksu-list{display:flex;flex-direction:column;gap:10px}",
    ".gp-ksu-row{display:flex;align-items:center;gap:14px;padding:11px 13px;border:1px solid var(--gp-border);border-radius:13px;background:color-mix(in srgb,var(--gp-text) 3%,transparent)}",
    ".gp-ksu-text{min-width:0;flex:1}",
    ".gp-ksu-name{font-size:13px;font-weight:600;letter-spacing:.01em}",
    ".gp-ksu-sub{margin-top:4px;font-size:11.5px;line-height:1.6;color:var(--gp-muted)}",
    ".gp-switch{position:relative;flex:none;width:44px;height:26px;padding:0;border-radius:999px;border:1px solid var(--gp-border-2);background:color-mix(in srgb,var(--gp-text) 10%,transparent);cursor:pointer;transition:background .18s,border-color .18s}",
    ".gp-switch:disabled{opacity:.45;cursor:default}",
    ".gp-switch.is-on{background:color-mix(in srgb,var(--gp-success) 78%,transparent);border-color:color-mix(in srgb,var(--gp-success) 60%,transparent)}",
    ".gp-switch-knob{position:absolute;top:2px;left:2px;width:20px;height:20px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.35);transition:transform .18s}",
    ".gp-switch.is-on .gp-switch-knob{transform:translateX(18px)}",
    "@media (max-width:860px){.gp-columns{grid-template-columns:1fr}}",
    "@media (max-width:720px){.gp-root{padding:20px 16px 34px}.gp-hero{gap:12px}.gp-hero-icon{width:40px;height:40px;border-radius:12px}.gp-title{font-size:20px}.gp-meta{grid-template-columns:1fr}.gp-columns{grid-template-columns:1fr}}",
    ".gp-screen-card{margin-bottom:16px}",
    ".gp-screen-overlay{position:fixed;inset:0;z-index:1300;pointer-events:auto;display:flex;flex-direction:column;gap:10px;padding:max(12px,var(--dsh-frame-overlay-top,12px)) 16px 14px;background:#08090c;box-sizing:border-box;-webkit-app-region:no-drag}",
    ".gp-screen-overlay *{-webkit-app-region:no-drag}",
     ".gp-screen-overlay-head{display:flex;align-items:center;gap:10px;flex:none;min-height:38px;color:var(--gp-text)}",
     ".gp-screen-overlay-head .gp-title{font-size:15px;font-weight:650;margin:0}",
     ".gp-screen-overlay-head .gp-spacer{flex:1}",
     ".gp-screen-overlay-stage{position:relative;flex:1;min-height:0;display:flex;align-items:center;justify-content:center;background:#050507;border:1px solid var(--gp-border-2);border-radius:14px;overflow:hidden}",
     ".gp-screen-overlay-stage canvas{display:block;max-width:100%;max-height:100%;width:auto;height:auto;object-fit:contain;user-select:none}",
     ".gp-screen-overlay-foot{flex:none}",
     ".gp-screen-overlay-foot .gp-screen-text{margin-top:8px}",
    ".gp-screen-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:12px}",
    ".gp-screen-stage{position:relative;width:100%;max-width:320px;max-height:560px;margin:0 auto;background:#050507;border:1px solid var(--gp-border-2);border-radius:13px;overflow:hidden;box-shadow:0 10px 30px rgba(0,0,0,.28)}",
    ".gp-screen-stage canvas{display:block;width:100%;height:100%;object-fit:contain;user-select:none}",
    ".gp-screen-hit{position:absolute;inset:0;cursor:crosshair;touch-action:none}",
    ".gp-screen-placeholder{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;min-height:280px;color:var(--gp-faint);font-size:11.5px;text-align:center;padding:20px}",
    ".gp-screen-controls{display:flex;align-items:center;gap:7px;flex-wrap:wrap;margin-top:12px;justify-content:center}",
    ".gp-screen-text{display:flex;align-items:center;gap:7px;margin-top:9px}",
    ".gp-screen-pkg{display:flex;align-items:center;gap:7px;flex-wrap:wrap;margin-bottom:12px}",
    ".gp-screen-pkg .gp-input{flex:1 1 200px;font-family:var(--gp-mono);letter-spacing:0}",
    ".gp-screen-start{display:flex;flex-direction:column;gap:10px;margin-bottom:12px}",
    ".gp-apps{border:1px solid var(--gp-border);border-radius:12px;padding:10px;background:var(--gp-surface-2)}",
    ".gp-apps-head{display:flex;align-items:center;gap:8px;margin-bottom:6px}",
    ".gp-apps-title{font-size:12px;color:var(--gp-muted);flex:none}",
    ".gp-apps-search{flex:1;min-width:0}",
    ".gp-apps-hint{font-size:12px;color:var(--gp-muted);padding:6px 2px}",
    ".gp-apps-hint.is-error{color:var(--gp-danger)}",
    ".gp-apps-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(92px,1fr));gap:6px;max-height:236px;overflow:auto;padding:2px 4px 2px 2px}",
    ".gp-app{display:flex;flex-direction:column;align-items:center;gap:4px;padding:7px 2px 6px;border:1px solid transparent;border-radius:10px;background:transparent;cursor:pointer;color:inherit;font:inherit}",
    ".gp-app:hover{background:var(--gp-hover);border-color:var(--gp-border-2)}",
    ".gp-app.is-sel{border-color:var(--gp-success)}",
    ".gp-app:disabled{opacity:.55;cursor:default}",
    ".gp-app-icon{width:38px;height:38px;border-radius:10px;object-fit:contain;background:color-mix(in srgb,var(--gp-text) 7%,transparent)}",
    ".gp-app-label{font-size:11px;line-height:1.25;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--gp-text)}",
    ".gp-app-pkg{font-size:9.5px;line-height:1.2;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--gp-muted);font-family:var(--gp-mono)}",
    ".gp-link-line{display:flex;align-items:center;gap:6px;font-size:10.5px;color:var(--gp-faint);margin-top:10px;word-break:break-all}",
    ".gp-lan-row{display:flex;align-items:center;gap:12px;margin-top:12px;padding:10px 11px;border:1px solid var(--gp-border);border-radius:11px;background:color-mix(in srgb,var(--gp-text) 3%,transparent)}",
    ".gp-lan-text{min-width:0;flex:1}",
    ".gp-lan-title{font-size:12px;font-weight:600}",
    ".gp-lan-sub{margin-top:3px;font-size:10.5px;line-height:1.55;color:var(--gp-muted)}",
    ".gp-lan-list{display:flex;flex-direction:column;gap:7px;margin-top:9px}",
    ".gp-lan-item{display:flex;align-items:center;gap:7px;flex-wrap:wrap}",
    ".gp-lan-iface{flex:0 0 100%;font-family:var(--gp-mono);font-size:10.5px;color:var(--gp-faint)}",
    ".gp-lan-item .gp-input{flex:1 1 auto;min-width:0;letter-spacing:0;font-size:11.5px}",
    ".gp-lan-note{margin-top:9px;font-size:11px;line-height:1.55;color:var(--gp-muted);word-break:break-word}"
  ].join("\n");

  function svgProps(props) {
    var p = props || {};
    return {
      width: p.size || 16,
      height: p.size || 16,
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: p.strokeWidth || 1.8,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      className: p.className || undefined,
      "aria-hidden": "true"
    };
  }

  function IcRefresh(p) {
    return h("svg", svgProps(p),
      h("path", { d: "M20 11a8 8 0 1 0-2.35 5.65" }),
      h("path", { d: "M20 4v7h-7" })
    );
  }

  function IcPhone(p) {
    return h("svg", svgProps(p),
      h("rect", { x: 7, y: 2.5, width: 10, height: 19, rx: 2.2 }),
      h("line", { x1: 10.6, y1: 5.2, x2: 13.4, y2: 5.2 }),
      h("line", { x1: 11, y1: 18.4, x2: 13, y2: 18.4 })
    );
  }

  function IcMonitor(p) {
    return h("svg", svgProps(p),
      h("rect", { x: 2.5, y: 3.5, width: 19, height: 13, rx: 2 }),
      h("line", { x1: 8, y1: 20.5, x2: 16, y2: 20.5 }),
      h("line", { x1: 12, y1: 16.5, x2: 12, y2: 20.5 })
    );
  }

  function IcFile(p) {
    return h("svg", svgProps(p),
      h("path", { d: "M6.5 2.8h7.2l4.8 4.8v13.6H6.5z" }),
      h("path", { d: "M13.7 2.8v4.8h4.8" }),
      h("path", { d: "M12 11.5v6" }),
      h("path", { d: "m9.5 15 2.5 2.5 2.5-2.5" })
    );
  }

  function IcEye(p) {
    return h("svg", svgProps(p),
      h("path", { d: "M2.2 12s3.6-6.4 9.8-6.4S21.8 12 21.8 12s-3.6 6.4-9.8 6.4S2.2 12 2.2 12Z" }),
      h("circle", { cx: 12, cy: 12, r: 2.7 })
    );
  }

  function IcEyeOff(p) {
    return h("svg", svgProps(p),
      h("path", { d: "M3 3l18 18" }),
      h("path", { d: "M10.6 6.1A10.6 10.6 0 0 1 12 6c6.2 0 9.8 6 9.8 6a18 18 0 0 1-3.2 3.9" }),
      h("path", { d: "M6.2 6.8C3.6 8.6 2.2 12 2.2 12s3.6 6 9.8 6a10 10 0 0 0 4.2-.9" }),
      h("path", { d: "M9.9 9.9a3 3 0 0 0 4.2 4.2" })
    );
  }

  function IcCopy(p) {
    return h("svg", svgProps(p),
      h("rect", { x: 8.5, y: 8.5, width: 11.5, height: 11.5, rx: 2 }),
      h("path", { d: "M15.5 8.5V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7.5a2 2 0 0 0 2 2h2.5" })
    );
  }

  function IcCheck(p) {
    return h("svg", svgProps(p), h("path", { d: "M20 6.5 9.5 17 4 11.5" }));
  }

  function IcX(p) {
    return h("svg", svgProps(p),
      h("path", { d: "M6 6l12 12" }),
      h("path", { d: "M18 6 6 18" })
    );
  }

  function IcShield(p) {
    return h("svg", svgProps(p),
      h("path", { d: "M12 2.8 20 6v6.1c0 4.9-3.4 7.9-8 9.1-4.6-1.2-8-4.2-8-9.1V6Z" }),
      h("path", { d: "m8.8 11.8 2.1 2.1 4.3-4.3" })
    );
  }

  function IcPower(p) {
    return h("svg", svgProps(p),
      h("path", { d: "M12 3v8" }),
      h("path", { d: "M7 6.3a8 8 0 1 0 10 0" })
    );
  }

  function IcTerminal(p) {
    return h("svg", svgProps(p),
      h("rect", { x: 2.8, y: 4, width: 18.4, height: 16, rx: 2.2 }),
      h("path", { d: "m7 9 3 3-3 3" }),
      h("path", { d: "M13 15h4" })
    );
  }

  function IcKey(p) {
    return h("svg", svgProps(p),
      h("circle", { cx: 8, cy: 8, r: 4 }),
      h("path", { d: "m11 11 8 8" }),
      h("path", { d: "m15.5 15.5 2-2" }),
      h("path", { d: "m18 18 2-2" })
    );
  }

  function IcSpark(p) {
    return h("svg", svgProps(p),
      h("path", { d: "M12 2.8 13.8 9l6.2 1.8-6.2 1.8L12 18.8l-1.8-6.2L4 10.8 10.2 9Z" }),
      h("path", { d: "M19 3.5v3M17.5 5h3" })
    );
  }

  function IcLink(p) {
    return h("svg", svgProps(p),
      h("path", { d: "M10.5 13.5a4.2 4.2 0 0 0 6 0l2.2-2.2a4.2 4.2 0 0 0-6-6l-1.2 1.2" }),
      h("path", { d: "M13.5 10.5a4.2 4.2 0 0 0-6 0l-2.2 2.2a4.2 4.2 0 0 0 6 6l1.2-1.2" })
    );
  }

  function IcAlert(p) {
    return h("svg", svgProps(p),
      h("circle", { cx: 12, cy: 12, r: 9 }),
      h("path", { d: "M12 7.5v5.5" }),
      h("path", { d: "M12 16.5h.01" })
    );
  }

  function IcClock(p) {
    return h("svg", svgProps(p),
      h("circle", { cx: 12, cy: 12, r: 9 }),
      h("path", { d: "M12 7v5l3.2 1.9" })
    );
  }

  function Badge(props) {
    return h("span", { className: "gp-badge " + (props.on ? "gp-badge-on" : "gp-badge-off") },
      h("span", { className: "gp-dot" }),
      h("span", null, props.children)
    );
  }

  function Section(props) {
    return h("section", { className: "gp-card" },
      h("div", { className: "gp-card-head" },
        props.icon ? h("span", { className: "gp-card-icon" }, h(props.icon, { size: 15 })) : null,
        h("div", { className: "gp-card-title" }, props.title),
        props.actions ? h("div", { className: "gp-card-actions" }, props.actions) : null
      ),
      h("div", { className: "gp-card-body" }, React.Children.toArray(props.children))
    );
  }

  function MetaGrid(props) {
    return h("div", { className: "gp-meta" }, props.items.map(function (item, i) {
      return h("div", { className: "gp-meta-cell", key: i },
        h("div", { className: "gp-meta-label" }, item.label),
        h("div", { className: "gp-meta-value" + (item.mono ? " gp-mono" : "") }, item.value)
      );
    }));
  }

  function useStyles() {
    useEffect(function () {
      var prev = document.getElementById(STYLE_ID);
      if (prev && prev.parentNode) prev.parentNode.removeChild(prev);
      var style = document.createElement("style");
      style.id = STYLE_ID;
      style.textContent = CSS;
      document.head.appendChild(style);
    }, []);
  }

  function ago(ts) {
    if (!ts) return "从未";
    var diff = Date.now() - Number(ts);
    if (!isFinite(diff) || diff < 0) return "刚刚";
    if (diff < 5000) return "刚刚";
    if (diff < 60000) return Math.floor(diff / 1000) + " 秒前";
    if (diff < 3600000) return Math.floor(diff / 60000) + " 分钟前";
    return Math.floor(diff / 3600000) + " 小时前";
  }

  function fmtTime(iso) {
    if (!iso) return "";
    try {
      var d = new Date(iso);
      if (isNaN(d.getTime())) return String(iso);
      var p = function (n) { return n < 10 ? "0" + n : String(n); };
      return (d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds());
    } catch (e) { return String(iso); }
  }

  function api(path, options) {
    var opts = options || {};
    opts.credentials = "same-origin";
    opts.cache = "no-store";
    if (opts.body !== undefined) {
      opts.headers = { "content-type": "application/json" };
      opts.body = JSON.stringify(opts.body);
    }
    return fetch(path, opts).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (body) {
        if (!res.ok) {
          var err = new Error(body.error || ("HTTP " + res.status));
          err.status = res.status;
          throw err;
        }
        return body;
      });
    });
  }

  function randomToken() {
    var alphabet = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    var bytes = new Uint8Array(18);
    crypto.getRandomValues(bytes);
    var out = "";
    for (var i = 0; i < bytes.length; i++) out += alphabet[bytes[i] % alphabet.length];
    return out;
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise(function (resolve, reject) {
      var area = document.createElement("textarea");
      area.value = text;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      try {
        document.execCommand("copy");
        resolve();
      } catch (err) {
        reject(err);
      }
      document.body.removeChild(area);
    });
  }

  function tierInfo(link) {
    var l = link || {};
    var screen = l.virtualScreen === true;
    if (l.tier === "root") return {
      label: "root 档",
      hint: screen ? "命令以 root 执行，虚拟屏可用" : "命令以 root 执行；虚拟屏能力未就绪"
    };
    if (l.tier === "privileged") return {
      label: "ADB / Shizuku 档",
      hint: screen
        ? "通过 " + (l.backend || "特权") + " shell 执行，虚拟屏可用"
        : "通过 " + (l.backend || "特权") + " shell 执行；虚拟屏未就绪"
    };
    if (l.tier === "user") return { label: "普通用户档", hint: "仅 App 权限，不能开启虚拟屏" };
    return { label: "—", hint: "等待手机上报权限档位" };
  }

  function auditInfo(row) {
    var ev = row.event;
    if (ev === "screen-start") return { title: "虚拟屏启动", cls: "ok", icon: IcMonitor };
    if (ev === "screen-stop") return { title: "虚拟屏关闭", cls: "", icon: IcMonitor };
    if (ev === "file-offer") return { title: "发送文件到手机", cls: "ok", icon: IcFile };
    if (ev === "file-done") return { title: "手机已下载文件", cls: "ok", icon: IcCheck };
    if (ev === "file-failed") return { title: "发送文件失败", cls: "err", icon: IcX };
    if (ev === "exec-result") {
      var ok = row.exitCode === 0;
      return { title: "命令完成", cls: ok ? "ok" : "err", icon: ok ? IcCheck : IcX };
    }
    if (ev === "exec-failed") return { title: "命令失败", cls: "err", icon: IcX };
    if (ev === "exec") return { title: "发出命令", cls: "", icon: IcTerminal };
    if (ev === "connected") return { title: "手机已连接", cls: "ok", icon: IcLink };
    if (ev === "disconnected") return { title: "手机已断开", cls: "", icon: IcPower };
    return { title: String(ev || "事件"), cls: "", icon: IcClock };
  }

  function PhoneBridgePage() {
    useStyles();

    var s = useState(null);
    var status = s[0], setStatus = s[1];
    var e = useState("");
    var error = e[0], setError = e[1];
    var le = useState("");
    var loadError = le[0], setLoadError = le[1];
    var l = useState(true);
    var loading = l[0], setLoading = l[1];
    var d = useState("");
    var draft = d[0], setDraft = d[1];
    var show = useState(false);
    var showToken = show[0], setShowToken = show[1];
    var m = useState("");
    var message = m[0], setMessage = m[1];
    var busyState = useState("");
    var busy = busyState[0], setBusy = busyState[1];
    var c = useState(false);
    var copied = c[0], setCopied = c[1];
    var hasFrameState = useState(false);
    var hasFrame = hasFrameState[0], setHasFrame = hasFrameState[1];
    var screenSocketRef = useRef(null);
    var cardCanvasRef = useRef(null);
    var overlayCanvasRef = useRef(null);
    var touchActiveRef = useRef(null);
    var playerRef = useRef(null);
    if (playerRef.current === null) {
      playerRef.current = { decoder: null, codec: "", lastFrame: null, gotVideo: false, dimW: 0, dimH: 0, videoUnsupported: false, lastResyncAt: 0, decodeErrors: 0, snapLoader: null, snapBusy: false, snapPending: null, snapLoadW: 0, snapLoadH: 0, snapPendingW: 0, snapPendingH: 0, snapShown: false, lastSnapshotAt: 0 };
    }
    var videoFbState = useState(typeof VideoDecoder !== "function");
    var videoFallback = videoFbState[0], setVideoFallback = videoFbState[1];
    var pkgState = useState("com.android.settings");
    var packageName = pkgState[0], setPackageName = pkgState[1];
    var appsState = useState({ list: [], error: "" });
    var appsInfo = appsState[0], setAppsInfo = appsState[1];
    var appsQueryState = useState("");
    var appsQuery = appsQueryState[0], setAppsQuery = appsQueryState[1];
    var textState = useState("");
    var screenText = textState[0], setScreenText = textState[1];
    var xp = useState(false);
    var expanded = xp[0], setExpanded = xp[1];
    // KSU 模块的开关表：后端 /manage/switches 读，写一个就回快照。
    var swState = useState(null);
    var switches = swState[0], setSwitches = swState[1];
    var swBusyState = useState("");
    var swBusy = swBusyState[0], setSwBusy = swBusyState[1];
    var lanBusyState = useState(false);
    var lanBusy = lanBusyState[0], setLanBusy = lanBusyState[1];
    var live = status !== null && status.connected === true;
    var screenInfo = (status && status.screen) || {};
    var screenOn = screenInfo.active === true && screenInfo.starting !== true;
    var linkInfo = (status && status.link) || {};
    var canScreen = linkInfo.virtualScreen === true;

    var adbFollowRef = useRef({ token: 0, timer: 0 });
    var adbSettlingState = useState(false);
    var adbSettling = adbSettlingState[0], setAdbSettling = adbSettlingState[1];

    var fpState = useState("");
    var filePath = fpState[0], setFilePath = fpState[1];
    var fbState = useState(false);
    var fileBusy = fbState[0], setFileBusy = fbState[1];
    var frState = useState("");
    var fileResult = frState[0], setFileResult = frState[1];
    var fdragState = useState(false);
    var fileDrag = fdragState[0], setFileDrag = fdragState[1];
    var fileDragDepth = useRef(0);
    var fpctState = useState(0);
    var filePercent = fpctState[0], setFilePercent = fpctState[1];
    var fcurState = useState("");
    var fileCurrentName = fcurState[0], setFileCurrentName = fcurState[1];
    var fileJobRef = useRef({ token: 0, timer: 0 });

    function fmtBytes(n) {
      if (typeof n !== "number" || !isFinite(n) || n < 0) return "";
      if (n < 1024) return n + " B";
      if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
      if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + " MB";
      return (n / 1024 / 1024 / 1024).toFixed(2) + " GB";
    }

    function fileErrorLabel(code) {
      var map = {
        "path-required": "请输入电脑上的文件或文件夹路径",
        "file-not-found": "电脑上找不到这个文件或文件夹",
        "not-a-file": "这个路径不是文件或文件夹",
        "empty-folder": "文件夹是空的，没有可发送的文件",
        "folder-read-failed": "无法读取这个文件夹",
        "file-timeout": "等待手机保存超时",
        "channel-closed": "手机连接已断开",
        "some-files-failed": "部分文件发送失败",
        "send-job-missing": "创建传输任务失败",
        "send-job-lost": "传输任务状态丢失",
        "app-not-connected": "手机上的 DSH Go 还没连上",
        "phone-send-failed": "手机桥发送失败"
      };
      return map[code] || String(code || "发送失败");
    }

    function droppedFilePath(dataTransfer) {
      if (!dataTransfer) return "";
      var candidates = [];
      try {
        if (dataTransfer.files) candidates = candidates.concat(Array.prototype.slice.call(dataTransfer.files));
      } catch (_) {}
      try {
        if (dataTransfer.items) {
          Array.prototype.slice.call(dataTransfer.items).forEach(function (item) {
            if (!item || item.kind !== "file") return;
            try {
              var file = item.getAsFile();
              if (file) candidates.push(file);
            } catch (_) {}
          });
        }
      } catch (_) {}
      for (var i = 0; i < candidates.length; i++) {
        var file = candidates[i];
        if (!file) continue;
        try {
          if (window.__DSH_HOST_PATHS__ && typeof window.__DSH_HOST_PATHS__.pathFor === "function") {
            var resolved = window.__DSH_HOST_PATHS__.pathFor(file);
            if (resolved) return String(resolved);
          }
        } catch (_) {}
        try {
          if (typeof file.path === "string" && file.path.length > 0) return file.path;
        } catch (_) {}
      }
      return "";
    }

    function finishFileJob(result) {
      var jobRef = fileJobRef.current;
      jobRef.timer = 0;
      setFileBusy(false);
      setFilePercent(0);
      setFileCurrentName("");
      if (!result || result.ok !== true) {
        setError("发送失败：" + fileErrorLabel(result && result.error ? result.error : "phone-send-failed"));
        return;
      }
      if (result.folder === true) {
        var folderText = "已发送文件夹 " + result.name + "（" + result.sent + "/" + result.files + " 个文件";
        if (typeof result.size === "number") folderText += "，" + fmtBytes(result.size);
        folderText += "）";
        if (result.failedCount) folderText += "，失败 " + result.failedCount + " 个";
        setFileResult(folderText + "，手机保存到 " + result.dest);
        return;
      }
      var name = result.name || "";
      var size = typeof result.size === "number" ? "（" + fmtBytes(result.size) + "）" : "";
      setFileResult("已发送 " + name + size + "，手机保存到 " + (result.dest || "Download/DSH-Go"));
    }

    function sendFileToPhone(overridePath) {
      if (fileBusy) return;
      var path = (typeof overridePath === "string" ? overridePath : filePath).trim();
      if (!path) { setError("请输入电脑上的文件或文件夹路径"); return; }
      var jobRef = fileJobRef.current;
      jobRef.token += 1;
      var myToken = jobRef.token;
      if (jobRef.timer) { clearTimeout(jobRef.timer); jobRef.timer = 0; }
      setFileBusy(true);
      setError("");
      setMessage("");
      setFileResult("");
      setFilePercent(0);
      setFileCurrentName(path.split(/[\\/]/).filter(Boolean).pop() || path);
      api("/dsh-go/phone/manage/send-file", { method: "POST", body: { path: path } })
        .then(function (body) {
          if (jobRef.token !== myToken) return;
          if (!body || body.ok !== true) throw new Error(body && body.error ? body.error : "phone-send-failed");
          if (!body.jobId) throw new Error("send-job-missing");
          var poll = function () {
            if (jobRef.token !== myToken) return;
            api("/dsh-go/phone/manage/send-file/status?id=" + encodeURIComponent(body.jobId))
              .then(function (status) {
                if (jobRef.token !== myToken) return;
                var job = status && status.job ? status.job : null;
                if (!job) throw new Error("send-job-lost");
                var pct = typeof job.percent === "number" && isFinite(job.percent) ? Math.max(0, Math.min(100, job.percent)) : 0;
                if (job.done !== true) setFilePercent(pct);
                if (job.currentName) setFileCurrentName(String(job.currentName));
                if (job.done === true) {
                  if (job.ok === true || job.sent > 0) {
                    setFilePercent(100);
                    jobRef.timer = setTimeout(function () {
                      if (jobRef.token !== myToken) return;
                      var result = job.result || {
                        ok: job.ok === true, folder: job.folder, name: job.name, files: job.files,
                        sent: job.sent, failedCount: job.failedCount, size: job.size, dest: job.dest, error: job.error
                      };
                      if (job.folder === true && result.folder !== true) result.folder = true;
                      finishFileJob(result);
                    }, 500);
                  } else {
                    finishFileJob(job.result || { ok: false, error: job.error || "phone-send-failed" });
                  }
                  return;
                }
                jobRef.timer = setTimeout(poll, 250);
              })
              .catch(function (err) {
                if (jobRef.token !== myToken) return;
                finishFileJob({ ok: false, error: err && err.message ? err.message : "phone-send-failed" });
              });
          };
          if (body.job && typeof body.job.percent === "number") {
            setFilePercent(Math.max(0, Math.min(100, body.job.percent)));
          }
          if (body.job && body.job.currentName) setFileCurrentName(String(body.job.currentName));
          jobRef.timer = setTimeout(poll, 200);
        })
        .catch(function (err) {
          if (jobRef.token !== myToken) return;
          finishFileJob({ ok: false, error: err && err.message ? err.message : "phone-send-failed" });
        });
    }

    function onFileDragEnter(ev) {
      ev.preventDefault();
      ev.stopPropagation();
      if (fileBusy) return;
      if (ev.dataTransfer && ev.dataTransfer.types && Array.prototype.indexOf.call(ev.dataTransfer.types, "Files") < 0) return;
      fileDragDepth.current += 1;
      setFileDrag(true);
    }

    function onFileDragOver(ev) {
      ev.preventDefault();
      ev.stopPropagation();
      if (fileBusy) {
        if (ev.dataTransfer) { try { ev.dataTransfer.dropEffect = "none"; } catch (_) {} }
        return;
      }
      if (ev.dataTransfer) { try { ev.dataTransfer.dropEffect = "copy"; } catch (_) {} }
    }

    function onFileDragLeave(ev) {
      ev.preventDefault();
      ev.stopPropagation();
      if (fileBusy) return;
      fileDragDepth.current = Math.max(0, fileDragDepth.current - 1);
      if (fileDragDepth.current === 0) setFileDrag(false);
    }

    function onFileDrop(ev) {
      ev.preventDefault();
      ev.stopPropagation();
      fileDragDepth.current = 0;
      setFileDrag(false);
      if (fileBusy) return;
      var path = droppedFilePath(ev.dataTransfer);
      if (!path) {
        setError("无法读取拖入项目的本地路径，请手动填写路径。");
        return;
      }
      setFilePath(path);
      setError("");
      setMessage("");
      setFileResult("");
      if (!connected) { setError("手机未连接，路径已填入。"); return; }
      sendFileToPhone(path);
    }

    function loadSwitches() {
      return api("/dsh-go/phone/manage/switches")
        .then(function (body) { setSwitches(body); })
        .catch(function () { setSwitches(null); });
    }

    // adbd 重启是异步的，端口要过几秒才真正 listen；切换后短间隔轮询，直到端口状态追上开关。
    function followAdbSettling() {
      var state = adbFollowRef.current;
      state.token += 1;
      var my = state.token;
      if (state.timer) clearTimeout(state.timer);
      setAdbSettling(true);
      var started = Date.now();
      function step() {
        if (state.token !== my) return;
        api("/dsh-go/phone/manage/switches").then(function (body) {
          if (state.token !== my) return;
          if (body && body.ok !== false) setSwitches(body);
          var adb = body && body.adb;
          var done = adb && (body.adbNoPrompt ? adb.listening === true : adb.listening !== true);
          if (done || Date.now() - started > 8000) { setAdbSettling(false); return; }
          state.timer = setTimeout(step, 200);
        }).catch(function () {
          if (state.token !== my) return;
          state.timer = setTimeout(step, 400);
        });
      }
      state.timer = setTimeout(step, 250);
    }

    function flipSwitch(key, value) {
      setSwBusy(key);
      setMessage("");
      api("/dsh-go/phone/manage/switches", { method: "POST", body: { key: key, value: value } })
        .then(function (body) {
          setSwitches(body);
          setMessage(body && body.bridgeAvailable === false ? "已写入配置，但模块当前不可达（桥没连上）" : "已下发");
          if (key === "adbNoPrompt" && body && body.ok !== false) followAdbSettling();
        })
        .catch(function (err) { setError("设置失败：" + err.message); })
        .finally(function () { setSwBusy(""); });
    }

    function load() {
      loadSwitches();
      return api("/dsh-go/phone/manage/status").then(function (body) {
        setStatus(body);
        setLoadError("");
        setLoading(false);
        setDraft(function (prev) { return prev === "" ? (body.token || "") : prev; });
      }).catch(function (err) {
        setLoading(false);
        setLoadError(err.status === 401 || err.status === 403 ? "需要先登录 DSH 网页才能管理手机桥。" : ("读取状态失败：" + err.message));
      });
    }

    useEffect(function () {
      load();
      var timer = setInterval(load, 3000);
      return function () { clearInterval(timer); };
    }, []);

    useEffect(function () {
      if (!live || !canScreen) return undefined;
      var cancelled = false;
      function fetchApps() {
        api("/dsh-go/phone/manage/apps").then(function (body) {
          if (cancelled) return;
          if (body && body.ok === true && Array.isArray(body.apps)) {
            setAppsInfo({ list: body.apps, error: "" });
          } else {
            setAppsInfo(function (prev) {
              return { list: prev.list, error: (body && body.error) || "读取应用列表失败" };
            });
          }
        }).catch(function (err) {
          if (cancelled) return;
          setAppsInfo(function (prev) {
            return { list: prev.list, error: err && err.message ? err.message : "读取应用列表失败" };
          });
        });
      }
      fetchApps();
      var timer = setInterval(fetchApps, 10 * 60 * 1000);
      return function () { cancelled = true; clearInterval(timer); };
    }, [live, canScreen]);

    useEffect(function () {
      if (!expanded) return undefined;
      function onKey(ev) {
        if (ev.key !== "Escape") return;
        ev.stopPropagation();
        if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
        setExpanded(false);
      }
      window.addEventListener("keydown", onKey, true);
      return function () { window.removeEventListener("keydown", onKey, true); };
    }, [expanded]);

    function hex2(n) { return ("0" + (n & 255).toString(16)).slice(-2); }

    function codecFromAnnexB(bytes) {
      var i = 0, n = bytes.length;
      while (i + 4 < n) {
        if (bytes[i] === 0 && bytes[i + 1] === 0) {
          var sc = 0;
          if (bytes[i + 2] === 1) sc = 3;
          else if (bytes[i + 2] === 0 && bytes[i + 3] === 1) sc = 4;
          if (!sc) { i += 1; continue; }
          var start = i + sc;
          if (start + 4 > n) break;
          if ((bytes[start] & 0x1f) === 7) {
            return "avc1." + hex2(bytes[start + 1]) + hex2(bytes[start + 2]) + hex2(bytes[start + 3]);
          }
          i = start + 1;
        } else {
          i += 1;
        }
      }
      return "";
    }

    function closeDecoder() {
      var p = playerRef.current;
      if (p && p.decoder) {
        try { if (p.decoder.state !== "closed") p.decoder.close(); } catch (_) {}
        p.decoder = null;
        p.codec = "";
      }
    }

    function requestResync() {
      var p = playerRef.current;
      var now = Date.now();
      if (!p || now - (p.lastResyncAt || 0) < 800) return;
      p.lastResyncAt = now;
      var sock = screenSocketRef.current;
      if (!sock || sock.readyState !== 1) return;
      try { sock.send(JSON.stringify({ type: "resync" })); } catch (_) {}
    }

    function closePlayer() {
      closeDecoder();
      var p = playerRef.current;
      if (!p) return;
      if (p.lastFrame) {
        try { p.lastFrame.close(); } catch (_) {}
        p.lastFrame = null;
      }
      if (p.snapLoader) {
        try { p.snapLoader.onload = null; p.snapLoader.onerror = null; p.snapLoader.src = ""; } catch (_) {}
        p.snapLoader = null;
      }
      p.snapBusy = false;
      p.snapPending = null;
      p.snapLoadW = 0;
      p.snapLoadH = 0;
      p.snapPendingW = 0;
      p.snapPendingH = 0;
      p.snapShown = false;
      p.lastSnapshotAt = 0;
      p.gotVideo = false;
      p.dimW = 0;
      p.dimH = 0;
    }

    function drawScreenSource(source, sw, sh) {
      [cardCanvasRef.current, overlayCanvasRef.current].forEach(function (canvas) {
        if (!canvas) return;
        if (canvas.width !== sw) canvas.width = sw;
        if (canvas.height !== sh) canvas.height = sh;
        var ctx = canvas.getContext("2d", { alpha: false });
        if (!ctx) return;
        try { ctx.drawImage(source, 0, 0, sw, sh); } catch (_) {}
      });
    }

    function redrawLastFrame() {
      var p = playerRef.current;
      if (!p || !p.lastFrame) return;
      drawScreenSource(p.lastFrame, p.lastFrame.displayWidth || p.dimW || 720, p.lastFrame.displayHeight || p.dimH || 1600);
    }

    function ensureDecoder(codec) {
      var p = playerRef.current;
      if (p.decoder && p.codec === codec) return p.decoder;
      closeDecoder();
      var dec = new VideoDecoder({
        output: function (vf) {
          var cur = playerRef.current;
          if (!cur) { try { vf.close(); } catch (_) {} return; }
          var sw = vf.displayWidth || cur.dimW || 720;
          var sh = vf.displayHeight || cur.dimH || 1600;
          if (sw > 0 && sh > 0) drawScreenSource(vf, sw, sh);
          if (cur.lastFrame) cur.lastFrame.close();
          cur.lastFrame = vf.clone();
          vf.close();
          cur.decodeErrors = 0;
          if (!cur.gotVideo) { cur.gotVideo = true; setHasFrame(true); }
        },
        error: function () {
          closeDecoder();
          var cur = playerRef.current;
          if (!cur) return;
          cur.gotVideo = false;
          cur.decodeErrors = (cur.decodeErrors || 0) + 1;
          if (cur.decodeErrors >= 3) {
            // 连续多次解码错误：切换到 JPEG 快照模式兜底。
            cur.videoUnsupported = true;
            setVideoFallback(true);
          } else {
            requestResync();
          }
        }
      });
      dec.configure({ codec: codec, optimizeForLatency: true, avc: { format: "annexb" } });
      p.decoder = dec;
      p.codec = codec;
      return dec;
    }

    function handleVideoPacket(buf) {
      var p = playerRef.current;
      if (!p || p.videoUnsupported || typeof VideoDecoder !== "function" || !buf || buf.byteLength < 30) return;
      var view = new DataView(buf);
      if (view.getUint8(0) !== 0) return;
      var flags = view.getUint8(1);
      var key = (flags & 1) === 1;
      var w = view.getUint32(2);
      var h = view.getUint32(6);
      var ptsUs = Number(view.getBigUint64(10));
      var len = view.getUint32(26);
      if (!len || buf.byteLength < 30 + len) return;
      var data = new Uint8Array(buf, 30, len);
      if (typeof VideoDecoder !== "function") return;
      if (!p.decoder) {
        if (!key) return;
        var codec = codecFromAnnexB(data);
        if (!codec) return;
        try {
          ensureDecoder(codec);
        } catch (_) {
          closeDecoder();
          p.videoUnsupported = true;
          setVideoFallback(true);
          return;
        }
      }
      // Dropping a single delta frame would break the H.264 reference chain, so if
      // the decoder falls behind, reset it and wait for the next IDR (requested via resync).
      if (p.decoder.decodeQueueSize > 24) {
        closeDecoder();
        p.gotVideo = false;
        requestResync();
        return;
      }
      try {
        p.decoder.decode(new EncodedVideoChunk({ type: key ? "key" : "delta", timestamp: ptsUs, data: data }));
      } catch (_) {
        closeDecoder();
        p.gotVideo = false;
        requestResync();
        return;
      }
      if (w > 0 && h > 0 && (p.dimW !== w || p.dimH !== h)) {
        p.dimW = w;
        p.dimH = h;
        setStatus(function (prev) {
          if (!prev || !prev.screen) return prev;
          if (prev.screen.width === w && prev.screen.height === h) return prev;
          return Object.assign({}, prev, { screen: Object.assign({}, prev.screen, { width: w, height: h }) });
        });
      }
    }

    // JPEG 快照共用同一个 Image 解码；解码期间新到的帧只保留最新一张，避免长动画下
    // 每 33ms 新建 Image/dataURL 导致解码任务和内存无限堆积，最终卡死。
    function startSnapshotLoad(imageB64, w, h) {
      var p = playerRef.current;
      if (!p || p.gotVideo || typeof Image !== "function") {
        if (p) p.snapBusy = false;
        return;
      }
      if (!p.snapLoader) p.snapLoader = new Image();
      var loader = p.snapLoader;
      loader.onload = finishSnapshotLoad;
      loader.onerror = finishSnapshotLoad;
      p.snapBusy = true;
      p.snapLoadW = Number(w) || 0;
      p.snapLoadH = Number(h) || 0;
      try {
        loader.src = "data:image/jpeg;base64," + imageB64;
      } catch (_) {
        p.snapBusy = false;
        p.snapPending = null;
      }
    }

    function finishSnapshotLoad() {
      var p = playerRef.current;
      if (!p) return;
      var loader = p.snapLoader;
      if (loader && !p.gotVideo && loader.naturalWidth > 0 && loader.naturalHeight > 0) {
        var sw = p.snapLoadW > 0 ? p.snapLoadW : loader.naturalWidth;
        var sh = p.snapLoadH > 0 ? p.snapLoadH : loader.naturalHeight;
        p.dimW = sw;
        p.dimH = sh;
        drawScreenSource(loader, sw, sh);
        if (!p.snapShown) {
          p.snapShown = true;
          setHasFrame(true);
        }
      }
      p.snapBusy = false;
      var next = p.snapPending;
      if (next !== null && next !== undefined && !p.gotVideo) {
        var nw = p.snapPendingW, nh = p.snapPendingH;
        p.snapPending = null;
        startSnapshotLoad(next, nw, nh);
      }
    }

    function handleSnapshot(imageB64, w, h) {
      var p = playerRef.current;
      if (!p || !imageB64 || typeof Image !== "function") return;
      p.lastSnapshotAt = Date.now();
      if (p.gotVideo) return;
      if (p.snapBusy) {
        p.snapPending = imageB64;
        p.snapPendingW = Number(w) || 0;
        p.snapPendingH = Number(h) || 0;
        return;
      }
      startSnapshotLoad(imageB64, w, h);
    }

    function sendTouch(input, x, y) {
      var sock = screenSocketRef.current;
      if (!sock || sock.readyState !== 1) return;
      try {
        sock.send(JSON.stringify({
          type: "touch", input: input,
          x: Math.max(0, Math.min(1, x)),
          y: Math.max(0, Math.min(1, y))
        }));
      } catch (_) {}
    }

    // The plugin polls the phone once and fans frames out over this socket, so the
    // sidebar no longer runs its own 350 ms HTTP loop.
    useEffect(function () {
      if (!live || !screenOn) {
        closePlayer();
        setHasFrame(false);
        return undefined;
      }
      var stopped = false;
      var socket = null;
      var retry = null;
      function connect() {
        if (stopped) return;
        try {
          // The desktop app runs on dsh-app://app/, where location.host is not a
          // reachable server. DSH's connection service resolves the real stream
          // origin (HTTP, HTTPS, or the app's custom carrier) for us.
          socket = bridgeConnection && typeof bridgeConnection.openWebSocket === "function"
            ? bridgeConnection.openWebSocket("/dsh-go/phone/screen-stream")
            : new WebSocket((location.protocol === "https:" ? "wss:" : "ws:") + "//" + location.host + "/dsh-go/phone/screen-stream");
        }
        catch (err) { retry = setTimeout(connect, 1500); return; }
        try { socket.binaryType = "arraybuffer"; } catch (_) {}
        screenSocketRef.current = socket;
        socket.onmessage = function (event) {
          var data = event.data;
          if (typeof data !== "string") {
            if (data instanceof ArrayBuffer) {
              handleVideoPacket(data);
            } else if (data && typeof data.arrayBuffer === "function") {
              data.arrayBuffer().then(function (buf) { if (!stopped) handleVideoPacket(buf); }).catch(function () {});
            }
            return;
          }
          var body;
          try { body = JSON.parse(data); } catch (err) { return; }
          if (body.type === "frame" && body.image) {
            handleSnapshot(body.image, body.width, body.height);
            // 只在分辨率真正变化时更新状态，避免每帧触发整页 React 重渲染。
            if (Number(body.width) > 0 && Number(body.height) > 0) {
              setStatus(function (prev) {
                if (!prev || !prev.screen) return prev;
                if (prev.screen.width === body.width && prev.screen.height === body.height) return prev;
                return Object.assign({}, prev, {
                  screen: Object.assign({}, prev.screen, {
                    width: body.width,
                    height: body.height
                  })
                });
              });
            }
            return;
          }
          if (body.type === "screen" && body.screen) {
            setStatus(function (prev) {
              if (!prev) return prev;
              return Object.assign({}, prev, {
                connected: body.connected === true,
                link: body.link || prev.link,
                screen: body.screen
              });
            });
            if (body.screen.active !== true) {
              closePlayer();
              setHasFrame(false);
            }
          }
        };
        socket.onclose = function () {
          if (screenSocketRef.current === socket) screenSocketRef.current = null;
          if (!stopped) retry = setTimeout(connect, 1500);
        };
        socket.onerror = function () { try { socket.close(); } catch (err) {} };
      }
      connect();
      return function () {
        stopped = true;
        if (retry) clearTimeout(retry);
        screenSocketRef.current = null;
        if (socket) {
          socket.onclose = null;
          try { socket.close(); } catch (err) {}
        }
        closePlayer();
        setHasFrame(false);
      };
    }, [live, screenOn]);

    // 浏览器不支持 WebCodecs 时，或解码器已停止/在等下一个关键帧时，拉一张 JPEG 快照兜底，
    // 避免画面长时间停在"等待首帧"。
    useEffect(function () {
      if (!live || !screenOn) return undefined;
      var stopped = false;
      function poll() {
        if (!videoFallback) {
          var p = playerRef.current;
          if (p && p.gotVideo && p.decoder) return;
          // 有推送帧时不再额外走 HTTP 抓快照，避免 1.5 秒一次的重复解码。
          if (p && p.lastSnapshotAt && Date.now() - p.lastSnapshotAt < 3000) return;
        }
        api("/dsh-go/phone/manage/screen/frame").then(function (body) {
          if (stopped || !body) return;
          if (body.image) handleSnapshot(body.image, body.screen && body.screen.width, body.screen && body.screen.height);
        }).catch(function () {});
      }
      if (videoFallback) poll();
      var timer = setInterval(poll, videoFallback ? 500 : 1500);
      return function () { stopped = true; clearInterval(timer); };
    }, [live, screenOn, videoFallback]);

    useEffect(function () {
      redrawLastFrame();
    }, [expanded, screenOn, hasFrame]);

    function screenAction(action, extra) {
      return api("/dsh-go/phone/manage/screen/" + action, {
        method: "POST",
        body: extra || {}
      });
    }

    function screenErrorText(code) {
      var text = String(code || "");
      var known = {
        "tier-unsupported": "当前权限档位不支持虚拟屏（需要 root 或 ADB/Shizuku 档）",
        "tierUnsupported": "当前权限档位不支持虚拟屏（需要 root 或 ADB/Shizuku 档）",
        "taskActive": "手机上有正在运行的不打扰模式任务，请先结束任务再开虚拟屏",
        "channelUnavailable": "后台通道不可用，请检查 root / Shizuku / 无线 ADB 授权",
        "rootUnavailable": "找不到可用的 su",
        "locked": "手机处于锁屏状态，请先解锁",
        "identityChanged": "后台通道已被其他任务占用，请稍后重试",
        "releasePending": "上一次虚拟屏还在释放，请等一两秒再启动",
        "releaseUnconfirmed": "上一次虚拟屏释放未确认，请等一两秒再启动",
        "createFailed": "虚拟显示器创建失败，请稍后重试",
        "previewFailed": "虚拟屏预览启动失败，请稍后重试",
        "displayMissing": "虚拟显示器已不存在，请关闭后重新启动",
        "shellUnavailable": "特权 shell 不可用，请检查 Shizuku / 无线 ADB",
        "unavailable": "手机端暂时不可用，请稍后重试",
        "invalid-package": "包名格式不正确，例如 com.android.settings",
        "screenNotStarted": "虚拟屏未启动",
        "invalidArguments": "参数不正确",
        "timeout": "操作超时，请重试"
      };
      if (known[text]) return known[text];
      if (text.indexOf("no usable shell") >= 0) return "找不到可用的 shell，请检查权限档位";
      return text || "未知错误";
    }

    function startScreen(override) {
      var target = (typeof override === "string" && override.trim()) || packageName.trim();
      if (!target) { setError("请先选择或填写应用包名"); return; }
      setBusy("screen-start");
      setMessage("");
      setError("");
      // 720 short side at 30 fps: the tunnel has headroom and the screen is only
      // open on demand, so prefer a sharp, smooth picture over a tiny stream.
      var shortSide = 720;
      screenAction("start", { packageName: target, shortSide: shortSide, fps: 60, quality: 65 }).then(function (body) {
        // Do not reset the player here: the stream may already have delivered frames
        // while the start request was finishing; clearing now caused a flash followed
        // by the "等待首帧" placeholder until the next IDR arrived.
        setStatus(function (prev) {
          if (!prev) return prev;
          return Object.assign({}, prev, { screen: body.screen });
        });
        setMessage("虚拟屏已启动：" + (body.screen && body.screen.packageName ? body.screen.packageName : packageName));
        setExpanded(false);
      }).catch(function (err) {
        setError("启动虚拟屏失败：" + screenErrorText(err.message));
      }).then(function () { setBusy(""); });
    }

    function stopScreen() {
      setBusy("screen-stop");
      setMessage("");
      screenAction("stop").then(function (body) {
        closePlayer();
        setHasFrame(false);
        setStatus(function (prev) {
          if (!prev) return prev;
          return Object.assign({}, prev, { screen: body.screen });
        });
        setMessage("虚拟屏已关闭。");
      }).catch(function (err) {
        setError("关闭虚拟屏失败：" + screenErrorText(err.message));
      }).then(function () { setBusy(""); setExpanded(false); });
    }

    function openScreenWindow() {
      setError("");
      setExpanded(true);
    }

    function stagePoint(ev, el, clamp) {
      var w = Number(screenInfo.width) || 720;
      var h = Number(screenInfo.height) || 1600;
      var rect = el.getBoundingClientRect();
      var scale = Math.min(rect.width / w, rect.height / h);
      var rw = w * scale, rh = h * scale;
      var x = (ev.clientX - rect.left - (rect.width - rw) / 2) / rw;
      var y = (ev.clientY - rect.top - (rect.height - rh) / 2) / rh;
      if (!clamp && (x < 0 || x > 1 || y < 0 || y > 1)) return null;
      return { x: Math.max(0, Math.min(1, x)), y: Math.max(0, Math.min(1, y)) };
    }

    // 触控事件经 viewer WebSocket 实时下发，由手机端常驻线程注入 MotionEvent，
    // 不再等手指抬起才发一次 tap/swipe。
    function flushTouchMove() {
      var t = touchActiveRef.current;
      if (!t) return;
      t.raf = 0;
      sendTouch("move", t.x, t.y);
    }

    function stageDown(ev) {
      if (!screenOn || (ev.button != null && ev.button !== 0)) return;
      if (touchActiveRef.current !== null) return;
      var point = stagePoint(ev, ev.currentTarget, false);
      if (point === null) return;
      ev.preventDefault();
      touchActiveRef.current = { id: ev.pointerId, x: point.x, y: point.y, raf: 0 };
      try { ev.currentTarget.setPointerCapture(ev.pointerId); } catch (_) {}
      sendTouch("down", point.x, point.y);
    }

    function stageMove(ev) {
      var t = touchActiveRef.current;
      if (t === null || ev.pointerId !== t.id) return;
      var point = stagePoint(ev, ev.currentTarget, true);
      if (point === null) return;
      ev.preventDefault();
      t.x = point.x;
      t.y = point.y;
      if (!t.raf) t.raf = requestAnimationFrame(flushTouchMove);
    }

    function stageUp(ev) {
      var t = touchActiveRef.current;
      if (t === null || ev.pointerId !== t.id) return;
      touchActiveRef.current = null;
      if (t.raf) { cancelAnimationFrame(t.raf); t.raf = 0; }
      try { ev.currentTarget.releasePointerCapture(ev.pointerId); } catch (_) {}
      var point = stagePoint(ev, ev.currentTarget, true) || { x: t.x, y: t.y };
      sendTouch("up", point.x, point.y);
    }

    function stageCancel(ev) {
      var t = touchActiveRef.current;
      if (t === null || ev.pointerId !== t.id) return;
      touchActiveRef.current = null;
      if (t.raf) { cancelAnimationFrame(t.raf); t.raf = 0; }
      try { ev.currentTarget.releasePointerCapture(ev.pointerId); } catch (_) {}
      sendTouch("cancel", t.x, t.y);
    }

    function screenKey(action) {
      screenAction("input", { action: action }).catch(function (err) {
        setError("按键失败：" + err.message);
      });
    }

    function sendScreenText() {
      var value = screenText;
      if (!value) return;
      screenAction("input", { action: "text", text: value }).then(function () {
        setScreenText("");
      }).catch(function (err) {
        setError("输入失败：" + err.message);
      });
    }

    function toggleLan() {
      if (lanBusy) return;
      var next = !(status && status.lan && status.lan.enabled === true);
      setLanBusy(true);
      setMessage("");
      setError("");
      api("/dsh-go/phone/manage/lan", { method: "POST", body: { enabled: next } }).then(function (body) {
        setStatus(function (prev) {
          return prev ? Object.assign({}, prev, { lan: body.lan || prev.lan }) : prev;
        });
        setMessage(next ? "局域网 WS 地址已开启。" : "局域网 WS 地址已关闭。");
      }).catch(function (err) {
        setError("局域网开关失败：" + err.message);
        return api("/dsh-go/phone/manage/status").then(function (body) { setStatus(body); }).catch(function () {});
      }).then(function () { setLanBusy(false); });
    }

    function saveToken() {
      var value = draft.trim();
      if (value.length < 8) { setError("配对码至少 8 个字符。"); return; }
      setBusy("token");
      setMessage("");
      api("/dsh-go/phone/manage/token", { method: "POST", body: { token: value } }).then(function (body) {
        setStatus(function (prev) { return prev ? Object.assign({}, prev, { token: body.token }) : prev; });
        setDraft(body.token);
        setMessage("配对码已保存。手机端需要改成同一个配对码再连接。");
        setError("");
      }).catch(function (err) {
        setError("保存失败：" + err.message);
      }).then(function () { setBusy(""); });
    }

    function disconnect() {
      setBusy("disconnect");
      setMessage("");
      api("/dsh-go/phone/manage/disconnect", { method: "POST" }).then(function () {
        setMessage("已断开当前手机连接。");
        return load();
      }).catch(function (err) {
        setError("断开失败：" + err.message);
      }).then(function () { setBusy(""); });
    }

    function copyToken() {
      copyText(draft).then(function () {
        setCopied(true);
        setTimeout(function () { setCopied(false); }, 1800);
      }).catch(function () {
        setError("复制失败，请手动选择配对码。");
      });
    }

    var st = status || {};
    var dev = st.device || {};
    var connected = st.connected === true;
    var tier = tierInfo(st.link);
    var audit = Array.isArray(st.audit) ? st.audit.slice().reverse() : [];
    var modeLabel = function (mode) {
      return mode === "user" ? "普通用户" : mode === "privileged" ? "特权 shell" : mode === "root" ? "root" : "—";
    };

    var meta = [
      { label: "型号", value: connected ? (dev.model || "—") : "—" },
      { label: "系统", value: connected ? (dev.android || "—") : "—", mono: true },
      { label: "App 版本", value: connected ? (dev.appVersion || "—") : "—", mono: true },
      { label: "设备 ID", value: connected ? (dev.id || "—") : "—", mono: true },
      { label: "权限档位", value: connected ? tier.label : "—" },
      { label: "执行身份", value: connected ? modeLabel(st.lastMode) : "—" },
      { label: "Root", value: connected ? (dev.suInstalled === true ? "检测到 su" : dev.suInstalled === false ? "未检测到 su" : "—") : "—" },
      { label: "最近活动", value: st.lastSeen ? ago(st.lastSeen) : "—" },
      { label: "虚拟屏", value: connected ? (canScreen ? "可用" : "不可用") : "—" },
      { label: "执行中", value: String(st.pending || 0) }
    ];

    var deviceCard = h(Section, {
      title: "设备连接",
      icon: IcPhone,
      actions: h(Badge, { on: connected }, connected ? "已连接" : (loading ? "读取中…" : "未连接"))
    },
      h("div", { className: "gp-device" },
        h("div", { className: "gp-device-avatar" + (connected ? " is-on" : "") }, h(IcPhone, { size: 20 })),
        h("div", { className: "gp-device-info" },
          h("div", { className: "gp-device-name" }, connected ? (dev.name || "安卓手机") : "未连接设备"),
          h("div", { className: "gp-device-sub" },
            connected
              ? [
                  h("span", { className: "gp-device-channel" + (linkInfo.channel === "ksu" ? " is-ksu" : "") },
                    linkInfo.channel === "ksu" ? "KSU 模块连接" : "DSH Go App 连接"),
                  h("span", null, [dev.model, dev.android].filter(Boolean).join(" · "))
                ]
              : "在手机端打开手机桥开关后会自动连接"
          )
        )
      ),
      h(MetaGrid, { items: meta }),
      h("div", { className: "gp-device-foot" },
        h("div", { className: "gp-device-hint" }, h(IcShield, { size: 13 }), connected ? tier.hint : "仅由命令调用触发"),
        h("button", {
          className: "gp-btn gp-btn-danger",
          onClick: disconnect,
          disabled: !connected || busy === "disconnect"
        }, h(IcPower, { size: 14 }), busy === "disconnect" ? "断开中…" : "断开连接")
      )
    );

    useEffect(function () {
      if (!status) return;
      setDraft(function (prev) { return prev.length === 0 ? (status.token || "") : prev; });
    }, [status]);

    // 本机端点：插件一加载就在 Web 服务器上注册了 upgrade 路由，端口与 Web UI 相同，
    // 所以不需要「部署」，这里直接把真实地址显示出来给用户抄。
    // DSH App 的壳里 origin 是 dsh-app://app（不是 http(s)），拼不出 ws 地址，
    // 那种情况用后端从 req.socket.localPort 算出来的真值。
    var localWs = (status && status.localWs) || (function () {
      var o = String(window.location.origin || "");
      if (!/^https?:/i.test(o)) return "";
      return o.replace(/^http:/i, "ws:").replace(/^https:/i, "wss:") + "/dsh-go/phone";
    })();
    var lanInfo = st.lan || {};
    var lanOn = lanInfo.enabled === true;
    var lanRunning = lanInfo.running === true;
    var lanEntries = Array.isArray(lanInfo.addresses) ? lanInfo.addresses : [];
    var endpointCard = h(Section, {
      title: "WS 地址",
      icon: IcLink,
      actions: h("span", { className: "gp-count" }, lanOn ? "局域网已开" : "本机")
    },
      h("p", { className: "gp-hint" }, "插件已自动注册，端口与 Web UI 相同；同一局域网时手机直接填这个地址。下方开关可一键生成局域网可访问的 WS 地址。"),
      h("div", { className: "gp-token-row" },
        h("input", { className: "gp-input", type: "text", value: localWs || "（后端未上报端口）", readOnly: true, spellCheck: false }),
        h("button", {
          className: "gp-btn",
          onClick: function () {
            copyText(localWs).then(function () { setMessage("已复制本机 WS 地址。"); }).catch(function () { setMessage("复制失败，请手动选中。"); });
          }
        }, h(IcCopy, { size: 14 }), "复制")
      ),
      h("div", { className: "gp-lan-row" },
        h("div", { className: "gp-lan-text" },
          h("div", { className: "gp-lan-title" }, "局域网 WS 地址"),
          h("div", { className: "gp-lan-sub" }, "一键在局域网开放手机桥入口（只代理手机桥路径，配对码不变）。")
        ),
        h("button", {
          className: "gp-switch" + (lanOn ? " is-on" : ""),
          role: "switch",
          "aria-checked": lanOn ? "true" : "false",
          "aria-label": "局域网 WS 地址开关",
          disabled: lanBusy,
          onClick: toggleLan
        }, h("span", { className: "gp-switch-knob" }))
      ),
      lanOn ? h("div", { className: "gp-lan-list" },
        lanRunning && lanEntries.length > 0
          ? lanEntries.map(function (item, idx) {
              var url = item && item.url ? item.url : "";
              var label = item && item.interface
                ? item.interface + (item.address ? " · " + item.address : "")
                : ("局域网地址 " + (idx + 1));
              return h("div", { className: "gp-lan-item", key: url || idx },
                h("span", { className: "gp-lan-iface" }, label),
                h("input", { className: "gp-input", type: "text", value: url, readOnly: true, spellCheck: false, onFocus: function (ev) { try { ev.target.select(); } catch (e) {} } }),
                h("button", {
                  className: "gp-btn",
                  onClick: function () {
                    copyText(url).then(function () { setMessage("已复制局域网 WS 地址。"); }).catch(function () { setMessage("复制失败，请手动选中。"); });
                  }
                }, h(IcCopy, { size: 14 }), "复制")
              );
            })
          : h("div", { className: "gp-lan-note" },
              lanInfo.error
                ? ("开启失败：" + lanInfo.error)
                : (!lanRunning ? "正在开启局域网监听…" : "未检测到可用的局域网 IPv4 地址，请确认电脑已连 Wi-Fi 或以太网。")
            )
      ) : null
    );

    var tokenCard = h(Section, {
      title: "连接密码",
      icon: IcKey,
      actions: h("span", { className: "gp-count" }, "配对码")
    },
      h("p", { className: "gp-hint" }, "电脑端和手机端必须一致。修改后已连接的手机不会立刻掉线，但手机重新连接时必须使用新配对码。"),
      h("div", { className: "gp-token-row" },
        h("input", {
          className: "gp-input",
          type: showToken ? "text" : "password",
          value: draft,
          spellCheck: false,
          autoComplete: "off",
          placeholder: "至少 8 个字符",
          onChange: function (ev) { setDraft(ev.target.value); }
        }),
        h("button", {
          className: "gp-btn gp-icon-btn",
          onClick: function () { setShowToken(!showToken); },
          title: showToken ? "隐藏配对码" : "显示配对码",
          "aria-label": showToken ? "隐藏配对码" : "显示配对码"
        }, showToken ? h(IcEyeOff, { size: 15 }) : h(IcEye, { size: 15 })),
        h("button", {
          className: "gp-btn gp-icon-btn",
          onClick: copyToken,
          title: "复制配对码",
          "aria-label": "复制配对码"
        }, copied ? h(IcCheck, { size: 15 }) : h(IcCopy, { size: 15 }))
      ),
      h("div", { className: "gp-token-actions" },
        h("button", {
          className: "gp-btn",
          onClick: function () { setDraft(randomToken()); setShowToken(true); }
        }, h(IcSpark, { size: 14 }), "随机生成"),
        h("div", { className: "gp-spacer" }),
        h("button", {
          className: "gp-btn gp-btn-primary",
          onClick: saveToken,
          disabled: busy === "token"
        }, h(IcCheck, { size: 14 }), busy === "token" ? "保存中…" : "保存配对码")
      ),
      h("div", { className: "gp-note" },
        h(IcShield, { size: 15 }),
        h("span", null, "空闲时只每 25 秒做一次心跳检测，不会向手机发送任何 shell 命令。只有 agent 调用 phone_exec 时才会执行命令。")
      ),
      st.link && st.link.endpoint ? h("div", { className: "gp-link-line" }, h(IcLink, { size: 12 }), "手机实际连的地址：" + st.link.endpoint) : null
    );

    var screenStage = h("div", {
      className: "gp-screen-stage",
      style: { aspectRatio: (Number(screenInfo.width) || 720) + " / " + (Number(screenInfo.height) || 1600) }
    },
      screenOn ? h("canvas", { ref: cardCanvasRef, className: "gp-screen-canvas", style: { display: hasFrame ? "block" : "none" }, "aria-label": "虚拟屏实时画面" }) : null,
      !hasFrame
        ? h("div", { className: "gp-screen-placeholder" },
            h(IcMonitor, { size: 26 }),
            h("div", null, screenOn ? "等待首帧…" : "虚拟屏未启动"),
            h("div", null, screenOn ? "虚拟显示器正在渲染，首帧通常在 1 秒内到达。" : "启动后这里会显示虚拟显示器的实时画面。")
          )
        : null,
      screenOn ? h("div", { className: "gp-screen-hit", onPointerDown: stageDown, onPointerMove: stageMove, onPointerUp: stageUp, onPointerCancel: stageCancel, onContextMenu: function (ev) { ev.preventDefault(); } }) : null
    );

    var appList = appsInfo.list || [];
    var query = appsQuery.trim().toLowerCase();
    var visibleApps = appList.filter(function (app) {
      if (query === "") return true;
      return String(app.label || "").toLowerCase().indexOf(query) >= 0
        || String(app.pkg || "").toLowerCase().indexOf(query) >= 0;
    });

    var appsGrid = !screenOn ? h("div", { className: "gp-apps" },
      h("div", { className: "gp-apps-head" },
        h("span", { className: "gp-apps-title" }, "应用列表" + (appList.length ? "（" + appList.length + "）" : "")),
        h("input", {
          className: "gp-input gp-apps-search",
          type: "text",
          value: appsQuery,
          spellCheck: false,
          autoComplete: "off",
          placeholder: "搜索应用名或包名",
          onChange: function (ev) { setAppsQuery(ev.target.value); }
        })
      ),
      appsInfo.error ? h("div", { className: "gp-apps-hint is-error" }, appsInfo.error) : null,
      appList.length === 0 && !appsInfo.error ? h("div", { className: "gp-apps-hint" }, "正在读取手机应用列表…") : null,
      appList.length > 0 && visibleApps.length === 0 ? h("div", { className: "gp-apps-hint" }, "没有匹配的应用") : null,
      h("div", { className: "gp-apps-grid" }, visibleApps.map(function (app) {
        return h("button", {
          key: app.pkg,
          type: "button",
          className: "gp-app" + (packageName === app.pkg ? " is-sel" : ""),
          title: app.label + " · " + app.pkg,
          disabled: !connected || !canScreen || busy === "screen-start",
          onClick: function () { setPackageName(app.pkg); startScreen(app.pkg); }
        },
          h("img", {
            className: "gp-app-icon",
            src: "/dsh-go/phone/manage/apps/icon?pkg=" + encodeURIComponent(app.pkg),
            alt: "",
            loading: "lazy",
            draggable: false
          }),
          h("span", { className: "gp-app-label" }, app.label),
          h("span", { className: "gp-app-pkg" }, app.pkg)
        );
      }))
    ) : null;

    var screenPkgRow = screenOn ? null : h("div", { className: "gp-screen-start" },
      h("div", { className: "gp-screen-pkg" },
        h("input", {
          className: "gp-input",
          type: "text",
          value: packageName,
          spellCheck: false,
          autoComplete: "off",
          placeholder: "com.android.settings",
          onChange: function (ev) { setPackageName(ev.target.value); }
        }),
        h("button", {
          className: "gp-btn gp-btn-primary",
          onClick: function () { startScreen(); },
          disabled: !connected || !canScreen || busy === "screen-start"
        }, h(IcMonitor, { size: 14 }), busy === "screen-start" ? "启动中…" : "启动虚拟屏")
      ),
      appsGrid
    );

    var screenControls = screenOn ? h("div", { className: "gp-screen-controls" },
      h("button", { className: "gp-btn", onClick: function () { screenKey("back"); } }, "返回"),
      h("button", { className: "gp-btn", onClick: function () { screenKey("home"); } }, "桌面"),
      h("button", { className: "gp-btn", onClick: function () { screenKey("recents"); } }, "多任务"),
      h("button", {
        className: "gp-btn gp-btn-danger",
        onClick: stopScreen,
        disabled: busy === "screen-stop"
      }, h(IcPower, { size: 14 }), busy === "screen-stop" ? "关闭中…" : "关闭虚拟屏")
    ) : null;

    var screenTextRow = screenOn ? h("div", { className: "gp-screen-text" },
      h("input", {
        className: "gp-input",
        type: "text",
        value: screenText,
        placeholder: "向虚拟屏输入文字后回车",
        onChange: function (ev) { setScreenText(ev.target.value); },
        onKeyDown: function (ev) { if (ev.key === "Enter") sendScreenText(); }
      }),
      h("button", { className: "gp-btn", onClick: sendScreenText, disabled: !screenText }, "发送")
    ) : null;

    var screenOverlay = expanded && screenOn ? h("div", { className: "gp-screen-overlay" },
      h("div", { className: "gp-screen-overlay-head" },
        h("span", { className: "gp-card-icon" }, h(IcMonitor, { size: 15 })),
        h("div", { className: "gp-title" }, "虚拟屏 · " + (screenInfo.packageName || packageName || "Android")),
        h(Badge, { on: true }, "运行中"),
        h("div", { className: "gp-spacer" }),
        h("button", { className: "gp-btn", onClick: function () { setExpanded(false); }, title: "退出全屏（Esc）" }, "退出全屏")
      ),
      h("div", { className: "gp-screen-overlay-stage" },
        h("canvas", { ref: overlayCanvasRef, className: "gp-screen-canvas", style: { display: hasFrame ? "block" : "none" }, "aria-label": "虚拟屏实时画面" }),
        !hasFrame
          ? h("div", { className: "gp-screen-placeholder" },
              h(IcMonitor, { size: 30 }),
              h("div", null, "等待首帧…"),
              h("div", null, "虚拟显示器正在渲染，首帧通常在 1 秒内到达。")
            )
          : null,
        screenOn ? h("div", { className: "gp-screen-hit", onPointerDown: stageDown, onPointerMove: stageMove, onPointerUp: stageUp, onPointerCancel: stageCancel, onContextMenu: function (ev) { ev.preventDefault(); } }) : null
      ),
      h("div", { className: "gp-screen-overlay-foot" }, screenControls, screenTextRow)
    ) : null;

    var screenCard = h("div", { className: "gp-screen-card" }, h(Section, {
      title: "虚拟屏",
      icon: IcMonitor,
      actions: [
        h(Badge, { key: "state", on: screenOn }, screenOn ? "运行中" : "未启动"),
        canScreen && screenOn ? h("button", { key: "open", className: "gp-btn", onClick: openScreenWindow, title: "全屏查看并操作虚拟屏" }, "放大") : null
      ]
    },
      h("p", { className: "gp-hint" }, "在手机上创建独立虚拟显示器并启动指定应用，画面实时传回；点击触摸、拖动滑动，支持返回/桌面/多任务与文字输入。"),
      !connected
        ? h("div", { className: "gp-empty" },
            h("div", { className: "gp-empty-icon" }, h(IcMonitor, { size: 19 })),
            h("div", { className: "gp-empty-title" }, "手机未连接"),
            h("div", { className: "gp-empty-sub" }, "先在手机端打开手机桥开关，连接成功后即可启动虚拟屏。")
          )
        : !canScreen
          ? h("div", { className: "gp-banner gp-banner-err" }, h(IcAlert, { size: 15 }), h("span", null,
              tier.label === "普通用户档"
                ? "当前手机上报的是「普通用户档」，只拥有 App 权限，不能创建虚拟显示器。请在手机端把权限档位切到 root 或 ADB / Shizuku。"
                : "当前手机上报的是「" + tier.label + "」，但虚拟屏能力未就绪。请先在 DSH Go 的 Android Shell 页完成授权并连接（root 档请确认 su 可用），再重新打开手机桥。"))
          : (expanded ? null : [screenPkgRow, screenStage, screenControls, screenTextRow])
    ));

    var ringC = 2 * Math.PI * 52;
    var ringOffset = ringC * (1 - Math.max(0, Math.min(100, filePercent)) / 100);
    var fileCard = h("div", {
      className: "gp-file-drop" + (fileDrag ? " is-drag" : "") + (fileBusy ? " is-busy" : ""),
      onDragEnter: onFileDragEnter,
      onDragOver: onFileDragOver,
      onDragLeave: onFileDragLeave,
      onDrop: onFileDrop
    }, h(Section, {
      title: "发送文件到手机",
      icon: IcFile,
      actions: h(Badge, { on: !!connected }, connected ? "手机在线" : "未连接")
    },
      h("p", { className: "gp-hint" }, "把电脑上的文件或整个文件夹拖到这里，会自动识别本地路径并发送；也可以手动填写路径。手机保存到 Download/DSH-Go，文件夹保留目录结构。"),
      h("div", { className: "gp-dropzone" + (fileBusy ? " is-locked" : "") },
        h("div", { className: "gp-dropzone-title" }, fileDrag ? "松开即可发送" : "拖入文件或文件夹"),
        h("div", { className: "gp-dropzone-sub" }, "文件、文件夹均可；支持 APK、图片、文档、压缩包等大文件"),
        fileBusy ? h("div", { className: "gp-drop-lock", title: "传输中，暂不可发送新任务" },
          h("div", { className: "gp-drop-progress" },
            h("svg", { viewBox: "0 0 120 120", "aria-hidden": "true" },
              h("circle", { className: "gp-ring-bg", cx: "60", cy: "60", r: "52" }),
              h("circle", {
                className: "gp-ring-fg",
                cx: "60",
                cy: "60",
                r: "52",
                strokeDasharray: ringC.toFixed(2),
                strokeDashoffset: ringOffset.toFixed(2)
              })
            ),
            h("div", { className: "gp-drop-progress-text" },
              h("div", { className: "gp-drop-percent" }, Math.round(Math.max(0, Math.min(100, filePercent))) + "%"),
              h("div", { className: "gp-drop-currentName" }, fileCurrentName || "发送中…")
            )
          )
        ) : null
      ),
      h("div", { className: "gp-token-row" },
        h("input", {
          className: "gp-input",
          type: "text",
          value: filePath,
          placeholder: "~/文件或文件夹",
          spellCheck: false,
          disabled: fileBusy,
          onChange: function (ev) { setFilePath(ev.target.value); },
          onKeyDown: function (ev) { if (ev.key === "Enter" && !fileBusy && connected) sendFileToPhone(); }
        }),
        h("button", {
          className: "gp-btn gp-btn-primary",
          disabled: fileBusy || !connected || !filePath.trim(),
          onClick: sendFileToPhone,
          title: connected ? "发送到手机" : "手机未连接"
        }, fileBusy ? "发送中…" : "发送到手机")
      ),
      fileResult ? h("div", { className: "gp-hint" }, fileResult) : null
    ));

    var auditCard = h(Section, {
      title: "最近命令",
      icon: IcTerminal,
      actions: h("span", { className: "gp-count" }, "最近 20 条")
    },
      audit.length === 0
        ? h("div", { className: "gp-empty" },
            h("div", { className: "gp-empty-icon" }, h(IcTerminal, { size: 19 })),
            h("div", { className: "gp-empty-title" }, "还没有执行记录"),
            h("div", { className: "gp-empty-sub" }, "手机连上并通过 phone_exec 执行命令后，调用和结果会按时间线出现在这里。")
          )
        : h("div", { className: "gp-audit-list" }, audit.map(function (row, i) {
            var info = auditInfo(row);
            var isExec = row.event === "exec-result";
            var isFail = row.event === "exec-failed";
            return h("div", { className: "gp-audit-row", key: String(row.at || i) + "-" + i },
              h("div", { className: "gp-audit-icon " + info.cls }, h(info.icon, { size: 14 })),
              h("div", { className: "gp-audit-main" },
                h("div", { className: "gp-audit-top" },
                  h("div", { className: "gp-audit-title" }, info.title),
                  h("div", { className: "gp-audit-time" }, fmtTime(row.at))
                ),
                row.command ? h("div", { className: "gp-audit-cmd" }, String(row.command).slice(0, 300)) : null,
                (isExec || isFail) ? h("div", { className: "gp-audit-chips" },
                  isExec ? h("span", { className: "gp-chip " + (row.exitCode === 0 ? "ok" : "err") }, "exit " + String(row.exitCode)) : null,
                  isExec && row.mode ? h("span", { className: "gp-chip" }, modeLabel(row.mode)) : null,
                  isExec && row.durationMs ? h("span", { className: "gp-chip" }, row.durationMs + " ms") : null,
                  isFail && row.error ? h("span", { className: "gp-chip err" }, String(row.error).slice(0, 90)) : null
                ) : null
              )
            );
          }))
    );


    var ksuRows = [
      {
        key: "adbNoPrompt",
        title: "无弹窗 ADB",
        sub: "关闭 adbd 的密钥校验：任何客户端连 5555 都能直接进 shell。默认关闭，关着时 5555 完全不监听。"
      },
      {
        key: "usbDebugging",
        title: "USB 调试",
        sub: "对应系统的 adb_enabled。关掉后连 USB 也不认调试。"
      },
      {
        key: "wifiDebugging",
        title: "无线调试",
        sub: "对应系统的 adb_wifi_enabled（Android 11+ 的配对式无线调试）。"
      }
    ];
    var ksuCard = h(Section, { title: "KSU 模块", icon: IcShield },
      h("div", { className: "gp-ksu-state" },
        switches
          ? h(Badge, { on: switches.bridgeAvailable !== false }, switches.bridgeAvailable === false ? "模块不可达" : "模块在线")
          : h(Badge, { on: false }, loading ? "读取中…" : "未知"),
        adbSettling
          ? h("span", { className: "gp-ksu-hint" }, switches && switches.adbNoPrompt ? "adbd 正在重启，等待 5555 端口…" : "adbd 正在关闭…")
          : switches && switches.adb && switches.adb.listening
            ? h("span", { className: "gp-ksu-hint" }, "adbd 在 5555 上监听")
            : h("span", { className: "gp-ksu-hint" }, "5555 未监听")
      ),
      h("div", { className: "gp-ksu-list" },
        ksuRows.map(function (row) {
          var on = !!(switches && switches[row.key]);
          var disabled = !switches || swBusy === row.key;
          return h("div", { className: "gp-ksu-row", key: row.key },
            h("div", { className: "gp-ksu-text" },
              h("div", { className: "gp-ksu-name" }, row.title),
              h("div", { className: "gp-ksu-sub" }, row.sub)
            ),
            h("button", {
              className: "gp-switch" + (on ? " is-on" : ""),
              role: "switch",
              "aria-checked": on ? "true" : "false",
              disabled: disabled,
              onClick: function () { flipSwitch(row.key, !on); }
            }, h("span", { className: "gp-switch-knob" }))
          );
        })
      )
    );

    return h("div", { className: "gp-root" },
      screenOverlay ? ReactDOM.createPortal(screenOverlay, document.body) : null,
      h("div", { className: "gp-inner" },
        h("div", { className: "gp-hero" },
          h("div", { className: "gp-hero-icon" }, h(IcPhone, { size: 22 })),
          h("div", { className: "gp-hero-text" },
            h("div", { className: "gp-title-row" },
              h("h1", { className: "gp-title" }, "手机桥"),
              connected ? h(Badge, { on: true }, "已连接") : h(Badge, { on: false }, loading ? "读取中…" : "未连接")
            ),
            h("p", { className: "gp-subtitle" }, "通过网页服务器直连安卓手机；手机端在 DSH Go 的「远程主机 → 手机桥」填同一配对码并打开开关即可。")
          ),
          h("div", { className: "gp-hero-actions" },
            h("button", {
              className: "gp-btn",
              onClick: load,
              title: "刷新状态",
              "aria-label": "刷新状态"
            }, h(IcRefresh, { size: 14, className: loading ? "gp-spin" : "" }), "刷新")
          )
        ),
        (error || loadError) ? h("div", { className: "gp-banner gp-banner-err" }, h(IcAlert, { size: 15 }), h("span", null, error || loadError)) : null,
        message ? h("div", { className: "gp-banner gp-banner-ok" }, h(IcCheck, { size: 15 }), h("span", null, message)) : null,
        h("div", { className: "gp-columns" },
          h("div", { className: "gp-stack" }, deviceCard, ksuCard),
          h("div", { className: "gp-stack gp-stack-fill" }, tokenCard, endpointCard, fileCard)
        ),
        screenCard,
        auditCard
      )
    );
  }

  function apply(ctx) {
    bridgeConnection = ctx.connection || null;
    ctx.slots.inject("main", function () {
      return ctx.slots.register({ name: "main", key: PANEL_ID }, PhoneBridgePage);
    });
    ctx.slots.inject("sidebar.panellist", function () {
      return ctx.slots.register({
        name: "sidebar.panellist",
        id: PANEL_ID,
        order: 30,
        label: function () { return "手机桥"; }
      }, function (owner) { return h(IcPhone, { size: owner && owner.size ? owner.size : 18 }); });
    });
  }

  exports.name = "dsh-go-phone";
  exports.apply = apply;
  exports.inject = ["slots", "connection"];
  return module.exports;
}
});
/**
 * dsh-perception - browser half.
 *
 * Registers one page in the main column (`main` keyed slot) and one row in the
 * left sidebar's panel-list "More" menu (`sidebar.panellist.actions`).
 *
 * The page talks to the host through the plugin's exact Fetch routes:
 *   GET  /api/perception/tree|node|search|archive
 *   POST /api/perception/node|delete|restore|purge
 *
 * Plain JS on purpose: no build step, no extra dependencies beyond React.
 */
window.__ModuleLoader__.load({
  id: 'dsh-perception',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports

    const React = require('react')
    const { useState, useEffect, useMemo, useRef, useCallback } = React
    const h = React.createElement

    const PANEL_ID = 'dsh-perception'
    const API = '/api/perception'

    // Tinted chip palette: dot + text + soft background per node type.
    const TYPE_STYLE = {
      object: { color: '#2563eb', bg: '#eff4ff', label: 'object' },
      state: { color: '#059669', bg: '#ecfdf5', label: 'state' },
      event: { color: '#d97706', bg: '#fff7ed', label: 'event' },
      task: { color: '#7c3aed', bg: '#f5f3ff', label: 'task' },
    }
    const UNKNOWN_TYPE = { color: '#8b93a1', bg: '#f3f5f8', label: '未标注' }
    const FRAMEWORK_STYLE = { color: '#b45309', bg: '#fffbeb', label: '标准' }

    const CSS = `
.dshp-root{
  --p-fg:#1a1d23; --p-fg2:#5a6270; --p-fg3:#8b93a1;
  --p-bg:#ffffff; --p-bg-soft:#f8f9fb; --p-bg-sunk:#f1f3f7;
  --p-line:#e6e9ef; --p-line-soft:#eef1f6;
  --p-accent:#2563eb; --p-accent-soft:#eef4ff; --p-accent-line:#c7d9ff;
  --p-danger:#dc2626; --p-danger-soft:#fef2f2; --p-danger-line:#fecaca;
  --p-warn:#b45309; --p-warn-soft:#fffbeb; --p-warn-line:#fde68a;
  --p-s1:0 1px 2px rgba(16,24,40,.06),0 1px 3px rgba(16,24,40,.04);
  --p-s2:0 10px 28px rgba(16,24,40,.12),0 2px 8px rgba(16,24,40,.06);
  --p-s3:0 24px 60px rgba(16,24,40,.22);
  height:100%;display:flex;flex-direction:column;min-height:0;position:relative;
  background:var(--p-bg);color:var(--p-fg);
  font-family:ui-sans-serif,-apple-system,"Segoe UI",system-ui,"PingFang SC","Microsoft YaHei",sans-serif;
  font-size:13px;line-height:1.5;-webkit-font-smoothing:antialiased;
}
.dshp-root *{box-sizing:border-box}

/* ---------- header ---------- */
.dshp-header{display:flex;align-items:center;gap:10px;padding:0 14px;height:54px;flex:none;
  border-bottom:1px solid var(--p-line);background:var(--p-bg);z-index:3}
.dshp-brand{display:flex;align-items:center;gap:9px;min-width:0}
.dshp-brandIcon{width:28px;height:28px;border-radius:8px;display:grid;place-items:center;flex:none;
  background:linear-gradient(135deg,#eef4ff,#e5edff);color:var(--p-accent);border:1px solid var(--p-accent-line)}
.dshp-title{font-size:14.5px;font-weight:650;letter-spacing:.1px;white-space:nowrap}
.dshp-sub{font-size:11.5px;color:var(--p-fg3);white-space:nowrap}
.dshp-spacer{flex:1}

/* ---------- controls ---------- */
.dshp-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:30px;padding:0 11px;
  border:1px solid var(--p-line);border-radius:8px;background:var(--p-bg);color:var(--p-fg);
  cursor:pointer;font-size:12.5px;font-weight:500;white-space:nowrap;transition:background .14s,border-color .14s,box-shadow .14s,color .14s}
.dshp-btn:hover:not(:disabled){background:var(--p-bg-soft);border-color:#d8dde6}
.dshp-btn:active:not(:disabled){transform:translateY(.5px)}
.dshp-btn:disabled{opacity:.42;cursor:not-allowed}
.dshp-btn.primary{background:var(--p-accent);border-color:var(--p-accent);color:#fff;box-shadow:var(--p-s1)}
.dshp-btn.primary:hover:not(:disabled){background:#1d4ed8;border-color:#1d4ed8}
.dshp-btn.danger{color:var(--p-danger);border-color:var(--p-danger-line);background:var(--p-danger-soft)}
.dshp-btn.danger:hover:not(:disabled){background:#fee2e2;border-color:#fca5a5}
.dshp-btn.ghost{border-color:transparent;background:transparent}
.dshp-btn.ghost:hover:not(:disabled){background:var(--p-bg-sunk)}
.dshp-btn.icon{width:30px;padding:0;border-color:transparent;background:transparent;color:var(--p-fg2)}
.dshp-btn.icon:hover:not(:disabled){background:var(--p-bg-sunk);color:var(--p-fg)}
.dshp-vr{width:1px;height:20px;background:var(--p-line);flex:none}

.dshp-searchWrap{position:relative;display:flex;align-items:center}
.dshp-searchIcon{position:absolute;left:9px;color:var(--p-fg3);pointer-events:none;display:flex}
.dshp-search{height:32px;width:236px;padding:0 28px 0 30px;border:1px solid var(--p-line);border-radius:9px;
  background:var(--p-bg-soft);color:var(--p-fg);font-size:12.5px;outline:none;transition:border-color .14s,box-shadow .14s,background .14s}
.dshp-search::placeholder{color:var(--p-fg3)}
.dshp-search:focus{background:var(--p-bg);border-color:var(--p-accent);box-shadow:0 0 0 3px var(--p-accent-soft)}
.dshp-searchClear{position:absolute;right:6px;width:20px;height:20px;border:0;border-radius:6px;background:transparent;
  color:var(--p-fg3);cursor:pointer;display:grid;place-items:center;padding:0}
.dshp-searchClear:hover{background:var(--p-bg-sunk);color:var(--p-fg)}

/* ---------- split ---------- */
.dshp-split{flex:1;display:flex;min-height:0}
.dshp-left{display:flex;flex-direction:column;min-width:230px;max-width:62%;min-height:0;
  background:var(--p-bg-soft);border-right:1px solid var(--p-line)}
.dshp-paneHead{display:flex;align-items:center;gap:8px;padding:9px 12px 7px;flex:none}
.dshp-paneLabel{font-size:11px;font-weight:650;letter-spacing:.7px;text-transform:uppercase;color:var(--p-fg3)}
.dshp-paneCount{font-size:11px;color:var(--p-fg3);background:var(--p-bg-sunk);border-radius:20px;padding:1px 7px}
.dshp-tree{flex:1;overflow:auto;padding:2px 8px 12px}
.dshp-tree::-webkit-scrollbar{width:10px;height:10px}
.dshp-tree::-webkit-scrollbar-thumb{background:#d5dae3;border-radius:6px;border:3px solid var(--p-bg-soft)}
.dshp-tree::-webkit-scrollbar-thumb:hover{background:#c2c9d4}

.dshp-row{display:flex;align-items:center;gap:6px;height:30px;padding-right:8px;cursor:pointer;border-radius:8px;
  margin-bottom:1px;position:relative;transition:background .12s}
.dshp-row:hover{background:var(--p-bg-sunk)}
.dshp-row.active{background:var(--p-accent-soft)}
.dshp-row.active::before{content:"";position:absolute;left:0;top:6px;bottom:6px;width:2.5px;border-radius:2px;background:var(--p-accent)}
.dshp-row.active .dshp-label{font-weight:600;color:#12409c}
.dshp-chev{width:18px;height:18px;flex:none;display:grid;place-items:center;border:0;border-radius:5px;
  background:transparent;color:var(--p-fg3);cursor:pointer;padding:0;transition:transform .16s,background .12s}
.dshp-chev:hover{background:#e6eaf1;color:var(--p-fg2)}
.dshp-chev.open{transform:rotate(90deg)}
.dshp-chev.empty{visibility:hidden}
.dshp-dot{width:7px;height:7px;border-radius:50%;flex:none;box-shadow:0 0 0 3px rgba(0,0,0,.04)}
.dshp-label{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12.5px;color:var(--p-fg)}
.dshp-count{font-size:10.5px;color:var(--p-fg3);background:rgba(16,24,40,.05);border-radius:20px;
  padding:1px 6px;flex:none;font-variant-numeric:tabular-nums}
.dshp-lockBadge{display:inline-flex;align-items:center;color:var(--p-warn);flex:none;opacity:.9}
.dshp-rename{flex:1;height:23px;font-size:12.5px;border:1px solid var(--p-accent);border-radius:6px;
  padding:0 6px;background:var(--p-bg);color:inherit;outline:none;box-shadow:0 0 0 3px var(--p-accent-soft)}

.dshp-resizer{width:6px;cursor:col-resize;flex:none;background:transparent;position:relative;z-index:2}
.dshp-resizer::after{content:"";position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);
  width:2px;height:34px;border-radius:2px;background:transparent;transition:background .15s}
.dshp-resizer:hover::after{background:var(--p-accent-line)}

/* ---------- detail ---------- */
.dshp-right{flex:1;display:flex;flex-direction:column;min-width:0;min-height:0;background:var(--p-bg)}
.dshp-detailHead{flex:none;padding:12px 18px 10px;border-bottom:1px solid var(--p-line-soft)}
.dshp-crumb{display:flex;align-items:center;gap:5px;font-size:11.5px;color:var(--p-fg3);margin-bottom:9px;min-width:0}
.dshp-crumbSeg{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:220px}
.dshp-crumbSeg:last-child{color:var(--p-fg2);font-weight:550}
.dshp-field{display:flex;align-items:center;gap:9px}
.dshp-titleInput{flex:1;min-width:0;height:36px;padding:0 2px;border:0;border-bottom:1px solid transparent;
  background:transparent;color:var(--p-fg);font-size:19px;font-weight:650;letter-spacing:-.2px;outline:none;transition:border-color .14s}
.dshp-titleInput:hover:not(:disabled){border-bottom-color:var(--p-line)}
.dshp-titleInput:focus{border-bottom-color:var(--p-accent)}
.dshp-titleInput:disabled{color:var(--p-fg)}
.dshp-chip{display:inline-flex;align-items:center;gap:6px;height:23px;padding:0 9px;border-radius:20px;
  font-size:11.5px;font-weight:550;white-space:nowrap;flex:none;border:1px solid transparent}
.dshp-meta{font-size:11.5px;color:var(--p-fg3);margin-top:7px;font-variant-numeric:tabular-nums}
.dshp-meta b{font-weight:600;color:var(--p-fg2)}

.dshp-editor{flex:1;display:flex;flex-direction:column;min-height:0;padding:12px 18px 0}
.dshp-content{flex:1;width:100%;min-height:120px;resize:none;padding:14px 16px;
  border:1px solid var(--p-line);border-radius:11px;background:var(--p-bg-soft);color:var(--p-fg);
  font-family:ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,"Liberation Mono",monospace;
  font-size:12.5px;line-height:1.75;outline:none;transition:border-color .14s,box-shadow .14s,background .14s}
.dshp-content::placeholder{color:var(--p-fg3)}
.dshp-content:focus{background:var(--p-bg);border-color:var(--p-accent);box-shadow:0 0 0 3px var(--p-accent-soft)}
.dshp-content[readonly]{color:var(--p-fg2);background:#fbfaf7;border-color:#f0e7d6}

.dshp-actions{flex:none;display:flex;align-items:center;gap:8px;padding:12px 18px;flex-wrap:wrap}
.dshp-actions .dshp-grow{flex:1}
.dshp-hint{font-size:11px;color:var(--p-fg3)}

.dshp-notice{display:flex;align-items:flex-start;gap:8px;background:var(--p-warn-soft);
  border:1px solid var(--p-warn-line);color:#92400e;padding:8px 11px;border-radius:9px;font-size:11.5px;line-height:1.6;margin-bottom:10px}
.dshp-notice svg{flex:none;margin-top:1px}

/* ---------- footer ---------- */
.dshp-footer{flex:none;display:flex;align-items:center;gap:10px;height:34px;padding:0 14px;
  border-top:1px solid var(--p-line);background:var(--p-bg-soft);color:var(--p-fg3);font-size:11px}
.dshp-stat{display:inline-flex;align-items:center;gap:5px;font-variant-numeric:tabular-nums}
.dshp-stat b{font-weight:650;color:var(--p-fg2)}
.dshp-meter{width:92px;height:4px;border-radius:3px;background:#e2e6ee;overflow:hidden;flex:none}
.dshp-meterFill{height:100%;border-radius:3px;background:var(--p-accent);transition:width .3s}
.dshp-meterFill.warn{background:#d97706}
.dshp-meterFill.full{background:var(--p-danger)}

/* ---------- graph view ---------- */
.dshp-seg{display:inline-flex;align-items:center;gap:2px;padding:2px;border:1px solid var(--p-line);
  border-radius:9px;background:var(--p-bg)}
.dshp-segBtn{height:23px;padding:0 10px;border:0;border-radius:7px;background:transparent;
  color:var(--p-fg3);font-size:11.5px;font-weight:500;cursor:pointer;transition:background .12s,color .12s}
.dshp-segBtn:hover{color:var(--p-fg)}
.dshp-segBtn.on{background:var(--p-accent-soft);color:#12409c;font-weight:650}
.dshp-graphWrap{flex:1;position:relative;overflow:hidden;min-height:0;cursor:grab;touch-action:none;
  background-color:var(--p-bg);
  background-image:radial-gradient(circle at 1px 1px, #dfe4ec 1px, transparent 0);
  background-size:22px 22px}
.dshp-graphWrap:active{cursor:grabbing}
.dshp-graph{width:100%;height:100%;display:block;touch-action:none}
.dshp-graph text{font-family:ui-sans-serif,-apple-system,"Segoe UI",system-ui,"PingFang SC","Microsoft YaHei",sans-serif;
  user-select:none;pointer-events:none}
.dshp-gNode{cursor:pointer}
.dshp-gNode .dshp-gCard{transition:filter .12s}
.dshp-gNode:hover .dshp-gCard{filter:brightness(.975)}
.dshp-body{flex:1;position:relative;display:flex;min-height:0}
.dshp-graphCtrls{position:absolute;top:12px;left:12px;display:flex;gap:6px;z-index:7}
.dshp-graphHint{position:absolute;left:50%;bottom:14px;transform:translateX(-50%);font-size:11.5px;
  color:var(--p-fg3);background:var(--p-bg);border:1px solid var(--p-line);border-radius:20px;
  padding:4px 12px;box-shadow:var(--p-s1);pointer-events:none;white-space:nowrap;z-index:6}
.dshp-detailCard{position:absolute;top:12px;right:12px;bottom:12px;width:396px;max-width:calc(100% - 24px);
  background:var(--p-bg);border:1px solid var(--p-line);border-radius:14px;box-shadow:var(--p-s2);
  display:flex;flex-direction:column;min-height:0;overflow:hidden;z-index:8;animation:dshpSlide .18s cubic-bezier(.22,.61,.36,1)}
.dshp-detailCard .dshp-detailHead{padding:13px 15px 10px}
.dshp-detailCard .dshp-editor{padding:10px 15px 0}
.dshp-detailCard .dshp-actions{padding:10px 15px 13px}
.dshp-detailCard .dshp-titleInput{font-size:17px}
.dshp-searchPanel{position:absolute;left:12px;top:12px;bottom:12px;width:336px;max-width:calc(100% - 24px);
  background:var(--p-bg);border:1px solid var(--p-line);border-radius:14px;box-shadow:var(--p-s2);
  display:flex;flex-direction:column;min-height:0;overflow:hidden;z-index:8}
.dshp-searchPanel .dshp-results{flex:1;overflow:auto;padding:6px 8px}
.dshp-gBtn{height:28px;min-width:28px;padding:0 8px;border:1px solid var(--p-line);border-radius:8px;
  background:var(--p-bg);color:var(--p-fg2);cursor:pointer;display:inline-flex;align-items:center;justify-content:center;
  gap:4px;font-size:11.5px;box-shadow:var(--p-s1);transition:background .12s,color .12s}
.dshp-gBtn:hover{background:var(--p-bg-soft);color:var(--p-fg)}
.dshp-legend{position:absolute;left:10px;bottom:10px;display:flex;gap:10px;align-items:center;
  background:var(--p-bg);border:1px solid var(--p-line);border-radius:9px;padding:5px 9px;
  font-size:10.5px;color:var(--p-fg3);box-shadow:var(--p-s1);z-index:2}
.dshp-legendItem{display:inline-flex;align-items:center;gap:4px;white-space:nowrap}
.dshp-legendSep{width:1px;height:11px;background:var(--p-line)}

/* ---------- search results ---------- */
.dshp-results{flex:1;overflow:auto;padding:4px 8px 12px}
.dshp-resItem{display:flex;gap:9px;padding:8px 9px;border-radius:9px;cursor:pointer;transition:background .12s}
.dshp-resItem:hover{background:var(--p-bg-sunk)}
.dshp-resDot{margin-top:4px}
.dshp-resTitle{font-size:12.5px;font-weight:550;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dshp-resPath{font-size:11px;color:var(--p-fg3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
  font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}

/* ---------- empty ---------- */
.dshp-empty{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;
  color:var(--p-fg2);text-align:center;padding:40px 30px}
.dshp-emptyIcon{width:58px;height:58px;border-radius:18px;display:grid;place-items:center;
  background:linear-gradient(135deg,#f2f6ff,#e9f0ff);color:var(--p-accent);border:1px solid var(--p-accent-line)}
.dshp-emptyTitle{font-size:14px;font-weight:650;color:var(--p-fg)}
.dshp-emptyBody{font-size:12px;line-height:1.75;color:var(--p-fg3);max-width:330px}

/* ---------- drawer ---------- */
.dshp-overlay{position:absolute;inset:0;background:rgba(15,23,42,.26);backdrop-filter:blur(1.5px);
  display:flex;justify-content:flex-end;z-index:20;animation:dshpFade .16s ease-out}
.dshp-drawer{width:452px;max-width:94%;height:100%;background:var(--p-bg);display:flex;flex-direction:column;
  box-shadow:var(--p-s3);animation:dshpSlide .2s cubic-bezier(.22,.61,.36,1)}
.dshp-drawerHead{display:flex;align-items:center;gap:9px;padding:15px 18px;border-bottom:1px solid var(--p-line);flex:none}
.dshp-drawerTitle{font-size:14px;font-weight:650}
.dshp-drawerBody{flex:1;overflow:auto;padding:12px 14px 20px;background:var(--p-bg-soft)}
.dshp-archRow{background:var(--p-bg);border:1px solid var(--p-line);border-radius:11px;padding:12px 13px;
  margin-bottom:9px;box-shadow:var(--p-s1);transition:box-shadow .15s,border-color .15s}
.dshp-archRow:hover{box-shadow:var(--p-s2);border-color:#dbe0e9}
.dshp-archPath{font-weight:600;font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
  font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.dshp-archMeta{font-size:11px;color:var(--p-fg3);margin:4px 0 10px}
.dshp-archActions{display:flex;gap:7px}

/* ---------- modal ---------- */
.dshp-modalWrap{position:absolute;inset:0;background:rgba(15,23,42,.34);backdrop-filter:blur(2px);
  display:flex;align-items:center;justify-content:center;z-index:30;padding:20px;animation:dshpFade .14s ease-out}
.dshp-modal{width:432px;max-width:100%;background:var(--p-bg);border-radius:15px;box-shadow:var(--p-s3);
  animation:dshpPop .18s cubic-bezier(.22,.61,.36,1);overflow:hidden}
.dshp-modalHead{display:flex;align-items:center;gap:9px;padding:16px 18px 0}
.dshp-modalIcon{width:26px;height:26px;border-radius:8px;display:grid;place-items:center;flex:none}
.dshp-modalTitle{font-size:14.5px;font-weight:650}
.dshp-modalBody{padding:9px 18px 4px;font-size:12.5px;color:var(--p-fg2);line-height:1.7}
.dshp-modalFoot{display:flex;justify-content:flex-end;gap:8px;padding:14px 18px 16px}
.dshp-input{width:100%;height:34px;padding:0 11px;border:1px solid var(--p-line);border-radius:9px;
  background:var(--p-bg-soft);color:inherit;font-size:12.5px;outline:none;margin-top:10px;
  transition:border-color .14s,box-shadow .14s,background .14s}
.dshp-input:focus{background:var(--p-bg);border-color:var(--p-accent);box-shadow:0 0 0 3px var(--p-accent-soft)}
.dshp-select{width:100%;height:34px;padding:0 10px;border:1px solid var(--p-line);border-radius:9px;
  background:var(--p-bg-soft);color:inherit;font-size:12.5px;outline:none;margin-top:10px}
.dshp-select:focus{border-color:var(--p-accent);box-shadow:0 0 0 3px var(--p-accent-soft)}

/* ---------- toast ---------- */
.dshp-toast{position:absolute;left:50%;bottom:20px;transform:translateX(-50%);display:flex;align-items:center;gap:8px;
  background:#111827;color:#fff;padding:9px 15px;border-radius:11px;font-size:12.5px;z-index:40;
  box-shadow:var(--p-s2);max-width:82%;animation:dshpToast .2s cubic-bezier(.22,.61,.36,1)}
.dshp-toast span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dshp-toast svg{flex:none;color:#4ade80}

/* ---------- more-menu row ---------- */
.dshp-more{display:flex;align-items:center;gap:9px;width:100%;height:32px;padding:0 8px;border:0;border-radius:7px;
  background:transparent;color:inherit;font-size:13px;cursor:pointer;text-align:left;transition:background .12s}
.dshp-more:hover{background:rgba(16,24,40,.06)}
.dshp-moreIcon{display:flex;color:#6b7280}
.dshp-moreHint{margin-left:auto;font-size:11px;color:#9ca3af;background:rgba(16,24,40,.05);
  border-radius:20px;padding:1px 7px}

@keyframes dshpFade{from{opacity:0}to{opacity:1}}
@keyframes dshpSlide{from{transform:translateX(22px);opacity:.6}to{transform:none;opacity:1}}
@keyframes dshpPop{from{transform:scale(.97);opacity:0}to{transform:none;opacity:1}}
@keyframes dshpToast{from{transform:translate(-50%,8px);opacity:0}to{transform:translate(-50%,0);opacity:1}}

@media (max-width:767px){
  .dshp-header{height:auto;flex-wrap:wrap;gap:8px;padding:10px 12px}
  .dshp-header .dshp-sub{display:none}
  .dshp-header .dshp-spacer{display:none}
  .dshp-brand{flex:1;min-width:0}
  .dshp-searchWrap{order:9;flex:1 1 100%}
  .dshp-search{width:100%}
  .dshp-split{flex-direction:column}
  .dshp-left{width:100%!important;max-width:none;max-height:47%;border-right:0;border-bottom:1px solid var(--p-line)}
  .dshp-resizer{display:none}
  .dshp-detailHead{padding:11px 13px 9px}
  .dshp-editor{padding:10px 13px 0}
  .dshp-actions{padding:10px 13px}
  .dshp-titleInput{font-size:17px}
  .dshp-drawer{width:100%;max-width:100%}
  .dshp-crumbSeg{max-width:110px}
  .dshp-brand{display:none}
  .dshp-header .dshp-vr{display:none}
  .dshp-segBtn{padding:0 8px}
  .dshp-btn{padding:0 9px}
  .dshp-detailCard{left:10px;right:10px;top:auto;bottom:10px;width:auto;max-height:64%}
  .dshp-searchPanel{left:10px;right:10px;top:10px;bottom:auto;width:auto;max-height:54%}
  .dshp-searchPanel ~ .dshp-detailCard{display:none}
  .dshp-graphCtrls{top:10px}
  .dshp-graphHint{display:none}
}

@media (prefers-color-scheme: dark){
  .dshp-root{
    --p-fg:#e7e9ee; --p-fg2:#a8afbd; --p-fg3:#7d8595;
    --p-bg:#15171c; --p-bg-soft:#191c22; --p-bg-sunk:#22262e;
    --p-line:#2b303a; --p-line-soft:#242933;
    --p-accent:#5b8cff; --p-accent-soft:#1b2740; --p-accent-line:#2c4270;
    --p-danger:#f87171; --p-danger-soft:#2a1a1c; --p-danger-line:#5b2a2e;
    --p-warn:#fbbf24; --p-warn-soft:#2a2216; --p-warn-line:#54401c;
    --p-s1:0 1px 2px rgba(0,0,0,.4); --p-s2:0 10px 28px rgba(0,0,0,.5); --p-s3:0 24px 60px rgba(0,0,0,.65);
  }
  .dshp-row.active .dshp-label{color:#bcd0ff}
  .dshp-segBtn.on{color:#bcd0ff}
  .dshp-graphWrap{background-image:radial-gradient(circle at 1px 1px, #2b313c 1px, transparent 0)}
  .dshp-brandIcon{background:linear-gradient(135deg,#1b2740,#22304e)}
  .dshp-content[readonly]{background:#1c1a16;border-color:#3a3327}
  .dshp-emptyIcon{background:linear-gradient(135deg,#1b2233,#232c42)}
  .dshp-more:hover{background:rgba(255,255,255,.07)}
  .dshp-moreHint{background:rgba(255,255,255,.07)}
}
`

    /* ------------------------------------------------------------------ icons */

    const ICON_PATHS = {
      tree: ['M4 4.5h6v5H4z', 'M14 14.5h6v5h-6z', 'M14 4.5h6v5h-6z', 'M7 9.5v4h6.5v1'],
      back: ['M15 5l-7 7 7 7'],
      search: ['M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z', 'M20 20l-4.2-4.2'],
      plus: ['M12 5v14', 'M5 12h14'],
      chevron: ['M9 6l6 6-6 6'],
      lock: ['M7 11V8a5 5 0 0 1 10 0v3', 'M6 11h12v9H6z'],
      archive: ['M4 8h16v12H4z', 'M3 4h18v4H3z', 'M10 12h4'],
      trash: ['M4 7h16', 'M9 7V5h6v2', 'M6 7l1 13h10l1-13', 'M10 11v6', 'M14 11v6'],
      save: ['M5 4h11l3 3v13H5z', 'M8 4v6h8V4', 'M8 14h8v6H8z'],
      move: ['M4 7h6l2 2h8v9H4z', 'M12 13v4', 'M10 15l2 2 2-2'],
      restore: ['M4 10a8 8 0 1 1 2 6', 'M4 5v5h5'],
      close: ['M6 6l12 12', 'M18 6L6 18'],
      check: ['M4 12.5l5 5L20 6.5'],
      alert: ['M12 4l9 16H3z', 'M12 10v4', 'M12 17h.01'],
      dot: ['M12 12h.01'],
    }

    function Icon({ name, size = 16, strokeWidth = 1.8 }) {
      const paths = ICON_PATHS[name] || ICON_PATHS.dot
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, focusable: 'false',
      }, paths.map((d, i) => h('path', { key: i, d })))
    }

    /* ------------------------------------------------------------------ utils */

    async function api(path, options = {}) {
      const res = await fetch(API + path, {
        ...options,
        headers: { 'content-type': 'application/json', ...(options.headers || {}) },
      })
      let data
      try {
        data = await res.json()
      } catch {
        throw new Error(`HTTP ${res.status}`)
      }
      if (!res.ok || data.ok === false) throw new Error(data.error || `HTTP ${res.status}`)
      return data
    }

    function typeOf(content) {
      const m = /^\s*-\s*type:\s*(object|state|event|task)\b/im.exec(String(content || ''))
      return m ? m[1].toLowerCase() : null
    }

    function fmtTime(ts) {
      if (!ts) return '—'
      const d = new Date(Number(ts))
      const p = n => String(n).padStart(2, '0')
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
    }

    function buildByParent(nodes) {
      const map = new Map()
      for (const n of nodes) {
        const key = Number(n.parentId) || 0
        if (!map.has(key)) map.set(key, [])
        map.get(key).push(n)
      }
      for (const arr of map.values()) arr.sort((a, b) => a.id - b.id)
      return map
    }

    /* ------------------------------------------------------- graph layout */

    const GRAPH = { nodeW: 202, nodeH: 44, gapX: 60, gapY: 16 }

    // Phone-width canvas: the tree is too wide to show whole, so it collapses
    // to two readable levels and the detail card becomes a bottom sheet.
    const isNarrowScreen = () => (typeof window === 'undefined' ? false : window.innerWidth < 720)

    /** Cut text to fit `maxPx` (CJK ≈ 1em, ASCII ≈ 0.56em). */
    function truncateText(text, maxPx, fontSize) {
      let out = ''
      let acc = 0
      for (const ch of String(text || '')) {
        const w = ch.codePointAt(0) < 128 ? fontSize * 0.56 : fontSize
        if (acc + w > maxPx) return `${out}…`
        out += ch
        acc += w
      }
      return out
    }

    /**
     * Tidy horizontal tree: depth drives x, leaves stack on y and every parent
     * centres on its children. Collapsed nodes stop the recursion, so hiding a
     * big subtree also shrinks the canvas.
     */
    function layoutGraph(nodes, byParent, collapsed) {
      const { nodeW, nodeH, gapX, gapY } = GRAPH
      const pos = new Map()
      let cursor = 0

      const walk = (id, depth) => {
        const kids = byParent.get(id) || []
        if (!kids.length || collapsed.has(id)) {
          const y = cursor
          cursor += nodeH + gapY
          pos.set(id, { x: depth * (nodeW + gapX), y, depth })
          return y
        }
        const ys = kids.map(k => walk(k.id, depth + 1))
        const y = (ys[0] + ys[ys.length - 1]) / 2
        pos.set(id, { x: depth * (nodeW + gapX), y, depth })
        return y
      }

      const roots = nodes.filter(n => !(Number(n.parentId) || 0)).sort((a, b) => a.id - b.id)
      for (const r of roots) walk(r.id, 0)

      const edges = []
      for (const n of nodes) {
        const parentId = Number(n.parentId) || 0
        if (!parentId) continue
        if (pos.has(parentId) && pos.has(n.id)) edges.push({ from: parentId, to: n.id })
      }

      let minX = Infinity
      let minY = Infinity
      let maxX = 0
      let maxY = 0
      for (const p of pos.values()) {
        minX = Math.min(minX, p.x)
        minY = Math.min(minY, p.y)
        maxX = Math.max(maxX, p.x + nodeW)
        maxY = Math.max(maxY, p.y + nodeH)
      }
      if (!pos.size) { minX = 0; minY = 0; maxX = nodeW; maxY = nodeH }

      return { pos, edges, minX, minY, width: maxX - minX, height: maxY - minY, count: pos.size }
    }

    function Modal({ title, icon = 'alert', tone = 'warn', children, onClose }) {
      const tones = {
        warn: { bg: 'var(--p-warn-soft)', fg: 'var(--p-warn)' },
        danger: { bg: 'var(--p-danger-soft)', fg: 'var(--p-danger)' },
        accent: { bg: 'var(--p-accent-soft)', fg: 'var(--p-accent)' },
      }
      const t = tones[tone] || tones.warn
      return h('div', { className: 'dshp-modalWrap', onMouseDown: (e) => { if (e.target === e.currentTarget) onClose() } },
        h('div', { className: 'dshp-modal', role: 'dialog', 'aria-modal': 'true' },
          h('div', { className: 'dshp-modalHead' },
            h('span', { className: 'dshp-modalIcon', style: { background: t.bg, color: t.fg } }, h(Icon, { name: icon, size: 15 })),
            h('span', { className: 'dshp-modalTitle' }, title),
          ),
          children,
        ),
      )
    }

    const inject = ['slots', 'layout']

    function apply(ctx) {
      const styleId = 'dsh-perception-style'
      ctx.effect(() => {
        let el = document.getElementById(styleId)
        if (!el) {
          el = document.createElement('style')
          el.id = styleId
          document.head.appendChild(el)
        }
        el.textContent = CSS
        return () => {
          const node = document.getElementById(styleId)
          if (node) node.remove()
        }
      }, 'dsh-perception: styles')

      function MoreRow({ onDismiss }) {
        return h('button', {
          type: 'button',
          className: 'dshp-more',
          onClick: () => {
            try { onDismiss && onDismiss() } catch { /* ignore */ }
            ctx.layout.selectPanel(PANEL_ID)
          },
        },
          h('span', { className: 'dshp-moreIcon' }, h(Icon, { name: 'tree', size: 16 })),
          h('span', null, '感知档案'),
          h('span', { className: 'dshp-moreHint' }, '知识树'),
        )
      }

      function PerceptionPage() {
        const [snapshot, setSnapshot] = useState(null)
        const [selectedId, setSelectedId] = useState(0)
        const [draft, setDraft] = useState({ title: '', content: '' })
        const [dirty, setDirty] = useState(false)
        const [collapsed, setCollapsed] = useState(() => new Set())
        const [search, setSearch] = useState('')
        const [results, setResults] = useState([])
        const [editingId, setEditingId] = useState(0)
        const [editingTitle, setEditingTitle] = useState('')
        const [archiveOpen, setArchiveOpen] = useState(false)
        const [archiveRows, setArchiveRows] = useState([])
        const [archiveTotal, setArchiveTotal] = useState(0)
        const [modal, setModal] = useState(null)
        const [busy, setBusy] = useState(false)
        const [toast, setToast] = useState('')
        const [treeWidth, setTreeWidth] = useState(38)
        const [mode, setMode] = useState('graph')
        const [detailOpen, setDetailOpen] = useState(() => !isNarrowScreen())
        const [view, setView] = useState({ k: 1, x: 0, y: 0 })
        const splitRef = useRef(null)
        const graphWrapRef = useRef(null)
        const viewRef = useRef(view)
        const reservedRef = useRef(0)
        const searchRef = useRef(null)
        const titleRef = useRef(null)
        const toastTimer = useRef(0)
        const dragRef = useRef(false)
        viewRef.current = view

        const nodes = snapshot ? snapshot.nodes : []
        const byParent = useMemo(() => buildByParent(nodes), [nodes])
        const frameworkId = snapshot ? snapshot.frameworkId : 0
        const selected = nodes.find(n => n.id === selectedId) || null
        const selectedType = selected && selected.id !== frameworkId ? typeOf(selected.content) : null
        reservedRef.current = selected && detailOpen && mode === 'graph' ? 412 : 0
        const countSubtree = useCallback((id) => {
          let count = 1
          const walk = (pid) => {
            for (const child of (byParent.get(pid) || [])) {
              count++
              walk(child.id)
            }
          }
          walk(id)
          return count
        }, [byParent])

        const graph = useMemo(() => layoutGraph(nodes, byParent, collapsed), [nodes, byParent, collapsed])

        const activeChain = useMemo(() => {
          const byId = new Map(nodes.map(n => [n.id, n]))
          const chain = new Set()
          let cur = selectedId
          let guard = 0
          while (cur && byId.has(cur) && guard++ < 500) {
            chain.add(cur)
            cur = Number(byId.get(cur).parentId) || 0
          }
          return chain
        }, [selectedId, nodes])

        function flash(message) {
          setToast(message)
          clearTimeout(toastTimer.current)
          toastTimer.current = setTimeout(() => setToast(''), 2600)
        }

        const reload = useCallback(async (preferId) => {
          try {
            const data = await api('/tree')
            setSnapshot(data)
            const pick = preferId !== undefined ? preferId : selectedId
            const exists = data.nodes.some(n => n.id === pick)
            if (exists) {
              const node = data.nodes.find(n => n.id === pick)
              setSelectedId(node.id)
              setDraft({ title: node.title || '', content: node.content || '' })
              setDirty(false)
            } else if (data.frameworkId) {
              const node = data.nodes.find(n => n.id === data.frameworkId)
              setSelectedId(node.id)
              setDraft({ title: node.title || '', content: node.content || '' })
              setDirty(false)
            }
            return data
          } catch (error) {
            flash(`加载失败：${error.message}`)
            return null
          }
        }, [selectedId])

        useEffect(() => { void reload(0) }, [])

        // On a narrow viewport the whole tree never fits at a readable size, so
        // open it two levels deep: roots plus their children, grandchildren collapsed.
        const narrowInitRef = useRef(false)
        useEffect(() => {
          if (narrowInitRef.current || !nodes.length || !isNarrowScreen()) return
          narrowInitRef.current = true
          const depth = new Map()
          const walk = (id, d) => {
            depth.set(id, d)
            for (const kid of (byParent.get(id) || [])) walk(kid.id, d + 1)
          }
          for (const n of nodes) if (!(Number(n.parentId) || 0)) walk(n.id, 0)
          const next = new Set()
          for (const n of nodes) {
            if ((byParent.get(n.id) || []).length && (depth.get(n.id) || 0) >= 1) next.add(n.id)
          }
          if (next.size) setCollapsed(prev => new Set([...prev, ...next]))
        }, [nodes, byParent])

        useEffect(() => {
          if (!selected) return
          if (!dirty) setDraft({ title: selected.title || '', content: selected.content || '' })
        }, [selectedId, snapshot])

        useEffect(() => {
          const t = setTimeout(async () => {
            const q = search.trim()
            if (!q) { setResults([]); return }
            try {
              const data = await api(`/search?q=${encodeURIComponent(q)}`)
              setResults(data.results || [])
            } catch { /* keep old results */ }
          }, 220)
          return () => clearTimeout(t)
        }, [search])

        useEffect(() => {
          const onKey = (e) => {
            const mod = e.ctrlKey || e.metaKey
            if (mod && e.key.toLowerCase() === 's') {
              e.preventDefault()
              if (dirty) void save()
            } else if (mod && e.key.toLowerCase() === 'f') {
              e.preventDefault()
              searchRef.current && searchRef.current.focus()
            } else if (e.key === 'Escape') {
              if (modal) setModal(null)
              else if (archiveOpen) setArchiveOpen(false)
              else if (search) setSearch('')
            }
          }
          window.addEventListener('keydown', onKey)
          return () => window.removeEventListener('keydown', onKey)
        })

        useEffect(() => {
          const onMove = (e) => {
            if (!dragRef.current || !splitRef.current) return
            const rect = splitRef.current.getBoundingClientRect()
            const pct = ((e.clientX - rect.left) / rect.width) * 100
            setTreeWidth(Math.max(22, Math.min(62, pct)))
          }
          const onUp = () => { dragRef.current = false }
          window.addEventListener('mousemove', onMove)
          window.addEventListener('mouseup', onUp)
          return () => {
            window.removeEventListener('mousemove', onMove)
            window.removeEventListener('mouseup', onUp)
          }
        }, [])

        /* ---------------- graph pan / zoom ---------------- */

        const fitGraph = useCallback(() => {
          const el = graphWrapRef.current
          if (!el) return
          const r = el.getBoundingClientRect()
          const g = graph
          if (!r.width || !r.height) return
          // The detail card floats over the canvas: on wide screens it takes a
          // right-hand column, on narrow ones it becomes a bottom sheet, so the
          // space it eats has to come off a different axis.
          const narrow = r.width < 720
          const cardOpen = reservedRef.current > 0
          let reserveW = 0
          let reserveH = 0
          if (narrow && cardOpen) {
            const cardEl = document.querySelector('.dshp-detailCard')
            const ch = cardEl ? cardEl.getBoundingClientRect().height : 0
            reserveH = ch > 40 ? ch + 18 : Math.min(r.height * 0.56, 430)
          } else if (!narrow && cardOpen) {
            reserveW = Math.min(Math.max(0, r.width - 220), reservedRef.current)
          }
          const padTop = narrow ? 46 : 0
          const availW = r.width - reserveW
          const availH = r.height - reserveH
          const minK = narrow ? 0.42 : 0.2
          const k = Math.max(minK, Math.min(1.15, Math.min((availW - 40) / g.width, (availH - padTop - 24) / g.height)))
          setView({
            k,
            x: (availW - g.width * k) / 2 - g.minX * k,
            y: padTop + (availH - padTop - g.height * k) / 2 - g.minY * k,
          })
        }, [graph])

        const zoomBy = useCallback((factor) => {
          const el = graphWrapRef.current
          if (!el) return
          const r = el.getBoundingClientRect()
          const v = viewRef.current
          const k = Math.max(0.24, Math.min(2.4, v.k * factor))
          const mx = r.width / 2
          const my = r.height / 2
          setView({ k, x: mx - (mx - v.x) * (k / v.k), y: my - (my - v.y) * (k / v.k) })
        }, [])

        // Wheel and touch gestures are bound from the canvas ref, not from an
        // effect keyed on `mode`. The panel mounts while the tree is still
        // loading, so on the first effect pass the canvas does not exist yet; a
        // one-shot effect never runs again and the gestures stay dead until
        // list/graph is toggled. Binding on attach also rebinds after toggles
        // and unbinds when the canvas unmounts.
        const graphOffRef = useRef(null)
        const attachGraphWrap = useCallback((el) => {
          if (graphOffRef.current) {
            graphOffRef.current()
            graphOffRef.current = null
          }
          graphWrapRef.current = el
          if (!el) return
          const clampK = (k) => Math.max(0.24, Math.min(2.4, k))
          const onWheel = (e) => {
            e.preventDefault()
            const r = el.getBoundingClientRect()
            const mx = e.clientX - r.left
            const my = e.clientY - r.top
            // deltaMode 1/2 = lines/pages (Firefox and some mice); normalise to
            // pixels so one notch feels the same everywhere.
            const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1
            const v = viewRef.current
            const k = clampK(v.k * Math.exp(-e.deltaY * unit * 0.0016))
            setView({ k, x: mx - (mx - v.x) * (k / v.k), y: my - (my - v.y) * (k / v.k) })
          }
          el.addEventListener('wheel', onWheel, { passive: false })

          // Touch: one finger pans, two fingers pinch-zoom around their
          // midpoint (and pan with it). A tap still reaches the node's click
          // handler; once a drag passes the slop we preventDefault so the
          // browser does not also synthesise a click after the pan.
          let touch = null
          const beginOne = (t) => {
            touch = { mode: 'one', x: t.clientX, y: t.clientY, v: viewRef.current, moved: false }
          }
          const beginTwo = (a, b) => {
            touch = {
              mode: 'two',
              d0: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1,
              mx: (a.clientX + b.clientX) / 2,
              my: (a.clientY + b.clientY) / 2,
              v: viewRef.current,
            }
          }
          const onTouchStart = (e) => {
            if (e.touches.length >= 2) {
              e.preventDefault()
              beginTwo(e.touches[0], e.touches[1])
            } else if (e.touches.length === 1) {
              beginOne(e.touches[0])
            }
          }
          const onTouchMove = (e) => {
            if (!touch) return
            if (e.touches.length >= 2) {
              if (touch.mode !== 'two') beginTwo(e.touches[0], e.touches[1])
              e.preventDefault()
              const a = e.touches[0]
              const b = e.touches[1]
              const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1
              const mx = (a.clientX + b.clientX) / 2
              const my = (a.clientY + b.clientY) / 2
              const v = touch.v
              const k = clampK(v.k * (d / touch.d0))
              // Keep the world point that was under the starting midpoint
              // anchored under the current midpoint, so pinch and drag combine.
              setView({
                k,
                x: mx - ((touch.mx - v.x) / v.k) * k,
                y: my - ((touch.my - v.y) / v.k) * k,
              })
              return
            }
            const t = e.touches[0]
            if (!t) return
            if (touch.mode === 'two') {
              // One finger lifted mid-pinch: carry on as a pan.
              beginOne(t)
              return
            }
            const dx = t.clientX - touch.x
            const dy = t.clientY - touch.y
            if (!touch.moved && Math.hypot(dx, dy) < 6) return
            touch.moved = true
            e.preventDefault()
            setView({ k: touch.v.k, x: touch.v.x + dx, y: touch.v.y + dy })
          }
          const onTouchEnd = (e) => {
            if (!touch) return
            if (e.touches.length >= 2) { beginTwo(e.touches[0], e.touches[1]); return }
            if (e.touches.length === 1) {
              if (touch.mode === 'two') beginOne(e.touches[0])
              return
            }
            touch = null
          }
          el.addEventListener('touchstart', onTouchStart, { passive: false })
          el.addEventListener('touchmove', onTouchMove, { passive: false })
          el.addEventListener('touchend', onTouchEnd)
          el.addEventListener('touchcancel', onTouchEnd)

          graphOffRef.current = () => {
            el.removeEventListener('wheel', onWheel)
            el.removeEventListener('touchstart', onTouchStart)
            el.removeEventListener('touchmove', onTouchMove)
            el.removeEventListener('touchend', onTouchEnd)
            el.removeEventListener('touchcancel', onTouchEnd)
          }
        }, [])

        const fitSigRef = useRef('')

        // Fit once per (layout, canvas size, card state). Runs after every render
        // because the canvas has no size on the first pass and the tree arrives
        // later; the signature keeps it from fighting the user's pan/zoom.
        useEffect(() => {
          if (mode !== 'graph') return
          const el = graphWrapRef.current
          if (!el) return
          const r = el.getBoundingClientRect()
          if (!r.width || !r.height) return
          const sig = `${graph.width}x${graph.height}x${graph.count}x${Math.round(r.width)}x${Math.round(r.height)}x${reservedRef.current}`
          if (fitSigRef.current === sig) return
          const id = requestAnimationFrame(() => {
            if (!graphWrapRef.current) return
            fitSigRef.current = sig
            fitGraph()
          })
          return () => cancelAnimationFrame(id)
        })

        function startPan(e) {
          if (e.button !== 0) return
          if (e.target && e.target.closest && e.target.closest('.dshp-gNode')) return
          const sx = e.clientX
          const sy = e.clientY
          const v0 = viewRef.current
          const onMove = (ev) => {
            setView({ k: v0.k, x: v0.x + ev.clientX - sx, y: v0.y + ev.clientY - sy })
          }
          const onUp = () => {
            window.removeEventListener('mousemove', onMove)
            window.removeEventListener('mouseup', onUp)
          }
          window.addEventListener('mousemove', onMove)
          window.addEventListener('mouseup', onUp)
        }

        function doSelect(id) {
          const node = nodes.find(n => n.id === id)
          if (!node) return
          setSelectedId(id)
          setDraft({ title: node.title || '', content: node.content || '' })
          setDirty(false)
          setEditingId(0)
          setDetailOpen(true)
        }

        function selectNode(id) {
          if (dirty) { setModal({ kind: 'discard', id }); return }
          doSelect(id)
        }

        async function save() {
          if (!selected || selectedId === frameworkId) return
          setBusy(true)
          try {
            await api('/node', {
              method: 'POST',
              body: JSON.stringify({ op: 'update', id: selectedId, title: draft.title, content: draft.content }),
            })
            await reload(selectedId)
            flash('已保存')
          } catch (error) {
            flash(`保存失败：${error.message}`)
          } finally { setBusy(false) }
        }

        async function createNode(parentId) {
          setBusy(true)
          try {
            const data = await api('/node', {
              method: 'POST',
              body: JSON.stringify({ op: 'create', parent: parentId, title: '新节点', content: '' }),
            })
            await reload(data.node.id)
            setTimeout(() => titleRef.current && titleRef.current.focus(), 30)
            flash('已创建，改好标题后按保存')
          } catch (error) {
            flash(`创建失败：${error.message}`)
          } finally { setBusy(false) }
        }

        async function commitRename() {
          if (!editingId) return
          const title = editingTitle.trim()
          setEditingId(0)
          if (!title) return
          try {
            await api('/node', { method: 'POST', body: JSON.stringify({ op: 'update', id: editingId, title }) })
            await reload(selectedId || editingId)
          } catch (error) {
            flash(`改名失败：${error.message}`)
          }
        }

        function askDelete() {
          if (!selected || selectedId === frameworkId) return
          setModal({ kind: 'delete', id: selectedId, title: selected.title, count: countSubtree(selectedId) })
        }

        async function doDelete() {
          const m = modal
          if (!m || m.kind !== 'delete') return
          setBusy(true)
          try {
            const data = await api('/delete', { method: 'POST', body: JSON.stringify({ id: m.id }) })
            setModal(null)
            await reload(selected && selected.parentId ? selected.parentId : 0)
            flash(`已归档 ${data.count || 0} 个节点，可在“归档”里恢复`)
          } catch (error) {
            flash(`归档失败：${error.message}`)
          } finally { setBusy(false) }
        }

        async function openArchive() {
          setArchiveOpen(true)
          try {
            const data = await api('/archive?limit=100')
            setArchiveRows(data.rows || [])
            setArchiveTotal(data.total || 0)
          } catch (error) {
            flash(`归档读取失败：${error.message}`)
          }
        }

        async function restoreRow(row) {
          setBusy(true)
          try {
            const data = await api('/restore', { method: 'POST', body: JSON.stringify({ archiveId: row.id }) })
            await openArchive()
            await reload(selectedId)
            flash(`已恢复 ${data.restored || 0} 个节点`)
          } catch (error) {
            flash(`恢复失败：${error.message}`)
          } finally { setBusy(false) }
        }

        async function doPurge() {
          const m = modal
          if (!m || m.kind !== 'purge') return
          if (m.confirm !== '删除') return
          setBusy(true)
          try {
            await api('/purge', { method: 'POST', body: JSON.stringify({ archiveId: m.row.id, confirm: '删除' }) })
            setModal(null)
            await openArchive()
            await reload(selectedId)
            flash('已彻底删除（不可恢复）')
          } catch (error) {
            flash(`删除失败：${error.message}`)
          } finally { setBusy(false) }
        }

        function askMove() {
          if (!selected || selectedId === frameworkId) return
          setModal({ kind: 'move', id: selectedId, parent: selected.parentId || 0 })
        }

        async function doMove() {
          const m = modal
          if (!m || m.kind !== 'move') return
          setBusy(true)
          try {
            await api('/node', { method: 'POST', body: JSON.stringify({ op: 'move', id: m.id, parent: m.parent }) })
            setModal(null)
            await reload(m.id)
            flash('已移动')
          } catch (error) {
            flash(`移动失败：${error.message}`)
          } finally { setBusy(false) }
        }

        function toggleCollapsed(id) {
          setCollapsed(prev => {
            const next = new Set(prev)
            if (next.has(id)) next.delete(id)
            else next.add(id)
            return next
          })
        }

        function renderRows(parentId, depth) {
          const arr = byParent.get(parentId) || []
          const out = []
          for (const node of arr) {
            const kids = byParent.get(node.id) || []
            const isCollapsed = collapsed.has(node.id)
            const active = node.id === selectedId
            const isFramework = node.id === frameworkId
            const style = isFramework ? FRAMEWORK_STYLE : (TYPE_STYLE[typeOf(node.content)] || UNKNOWN_TYPE)
            out.push(h('div', {
              key: node.id,
              className: `dshp-row${active ? ' active' : ''}`,
              style: { paddingLeft: 6 + depth * 15 },
              onClick: () => selectNode(node.id),
              onDoubleClick: (e) => {
                e.stopPropagation()
                if (isFramework) return
                setEditingId(node.id)
                setEditingTitle(node.title || '')
              },
            },
              h('button', {
                className: `dshp-chev${isCollapsed ? '' : ' open'}${kids.length ? '' : ' empty'}`,
                onClick: (e) => { e.stopPropagation(); if (kids.length) toggleCollapsed(node.id) },
                tabIndex: -1,
              }, h(Icon, { name: 'chevron', size: 13, strokeWidth: 2.2 })),
              h('span', { className: 'dshp-dot', style: { background: style.color } }),
              editingId === node.id
                ? h('input', {
                    autoFocus: true,
                    className: 'dshp-rename',
                    value: editingTitle,
                    onClick: (e) => e.stopPropagation(),
                    onChange: (e) => setEditingTitle(e.target.value),
                    onBlur: () => void commitRename(),
                    onKeyDown: (e) => {
                      if (e.key === 'Enter') { e.preventDefault(); void commitRename() }
                      if (e.key === 'Escape') { setEditingId(0) }
                    },
                  })
                : h('span', { className: 'dshp-label' }, node.title || '(未命名)'),
              isFramework ? h('span', { className: 'dshp-lockBadge', title: '固定标准，只读' }, h(Icon, { name: 'lock', size: 12 })) : null,
              kids.length ? h('span', { className: 'dshp-count' }, kids.length) : null,
            ))
            if (kids.length && !isCollapsed) out.push(...renderRows(node.id, depth + 1))
          }
          return out
        }

        function renderGraph() {
          if (!snapshot) return h('div', { className: 'dshp-emptyBody', style: { padding: '18px 12px' } }, '加载中…')
          const { nodeW, nodeH } = GRAPH
          const nodeById = new Map(nodes.map(n => [n.id, n]))
          const items = []
          for (const e of graph.edges) {
            const a = graph.pos.get(e.from)
            const b = graph.pos.get(e.to)
            if (!a || !b) continue
            const x1 = a.x + nodeW
            const y1 = a.y + nodeH / 2
            const x2 = b.x
            const y2 = b.y + nodeH / 2
            const dx = Math.max(28, (x2 - x1) * 0.55)
            const hot = activeChain.has(e.from) && activeChain.has(e.to)
            items.push(h('path', {
              key: `e${e.to}`,
              d: `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`,
              fill: 'none',
              stroke: hot ? 'var(--p-accent)' : '#cbd3df',
              strokeWidth: hot ? 2 : 1.4,
              strokeLinecap: 'round',
            }))
          }
          for (const [id, p] of graph.pos) {
            const n = nodeById.get(id)
            if (!n) continue
            const isFw = id === frameworkId
            const st = isFw ? FRAMEWORK_STYLE : (TYPE_STYLE[typeOf(n.content)] || UNKNOWN_TYPE)
            const kids = (byParent.get(id) || []).length
            const hiddenKids = collapsed.has(id) && kids > 0
            const sel = id === selectedId
            items.push(h('g', {
              key: `n${id}`,
              className: 'dshp-gNode',
              transform: `translate(${p.x},${p.y})`,
              onClick: () => selectNode(id),
              onDoubleClick: () => { if (kids) toggleCollapsed(id) },
            },
              h('rect', {
                className: 'dshp-gCard',
                width: nodeW,
                height: nodeH,
                rx: 10,
                fill: st.bg,
                stroke: sel ? 'var(--p-accent)' : st.color,
                strokeOpacity: sel ? 1 : 0.3,
                strokeWidth: sel ? 2 : 1,
              }),
              h('rect', { x: 1, y: 8, width: 3.5, height: nodeH - 16, rx: 2, fill: st.color }),
              h('text', { x: 15, y: nodeH / 2 + 4.8, fontSize: 13, fontWeight: 600, fill: 'var(--p-fg)' },
                truncateText(n.title || '(未命名)', nodeW - (kids ? 54 : 28), 13)),
              isFw
                ? h('g', { transform: `translate(${nodeW - 22},${nodeH / 2 - 6})`, opacity: 0.85 },
                    h('path', {
                      d: 'M2 5V4a3 3 0 0 1 6 0v1',
                      fill: 'none', stroke: FRAMEWORK_STYLE.color, strokeWidth: 1.4, strokeLinecap: 'round',
                    }),
                    h('rect', {
                      x: 1, y: 5, width: 8, height: 7, rx: 1.6,
                      fill: 'none', stroke: FRAMEWORK_STYLE.color, strokeWidth: 1.4,
                    }))
                : null,
              kids
                ? h('g', {
                    className: 'dshp-gPill',
                    style: { cursor: 'pointer' },
                    onClick: (e) => { e.stopPropagation(); toggleCollapsed(id) },
                  },
                    h('rect', {
                      x: nodeW - 32, y: nodeH / 2 - 10, width: 24, height: 20, rx: 10,
                      fill: hiddenKids ? 'rgba(217,119,6,.16)' : 'rgba(16,24,40,.06)',
                    }),
                    h('text', {
                      x: nodeW - 20, y: nodeH / 2 + 3.6, fontSize: 10.5, textAnchor: 'middle',
                      fill: hiddenKids ? '#b45309' : 'var(--p-fg2)',
                    }, kids > 99 ? '99+' : String(kids)))
                : null,
            ))
          }

          return h('div', { className: 'dshp-graphWrap', ref: attachGraphWrap, onMouseDown: startPan },
            h('svg', { className: 'dshp-graph' },
              h('g', { transform: `translate(${view.x},${view.y}) scale(${view.k})` }, items),
            ),
            h('div', { className: 'dshp-graphCtrls', style: { left: search.trim() ? 356 : 12 } },
              h('button', { className: 'dshp-gBtn', title: '放大', onClick: () => zoomBy(1.22) }, '+'),
              h('button', { className: 'dshp-gBtn', title: '缩小', onClick: () => zoomBy(1 / 1.22) }, '−'),
              h('button', { className: 'dshp-gBtn', title: '适应画布', onClick: fitGraph }, '适应'),
            ),
            search.trim() ? null : h('div', { className: 'dshp-legend' },
              ['object', 'state', 'event', 'task'].map(k => h('span', { key: k, className: 'dshp-legendItem' },
                h('span', { className: 'dshp-dot', style: { background: TYPE_STYLE[k].color } }),
                TYPE_STYLE[k].label,
              )),
              h('span', { className: 'dshp-legendSep' }),
              h('span', { className: 'dshp-legendItem' },
                h('span', { className: 'dshp-dot', style: { background: FRAMEWORK_STYLE.color } }), '标准'),
            ),
          )
        }

        const crumbSegs = useMemo(() => {
          if (!selected) return []
          const byId = new Map(nodes.map(n => [n.id, n]))
          const parts = []
          let cur = selected.id
          let guard = 0
          while (cur && byId.has(cur) && guard++ < 500) {
            const n = byId.get(cur)
            parts.unshift(n.title || '(未命名)')
            cur = Number(n.parentId) || 0
          }
          return parts
        }, [selected, nodes])

        const moveOptions = useMemo(() => {
          if (!modal || modal.kind !== 'move') return []
          const byId = new Map(nodes.map(n => [n.id, n]))
          const banned = new Set()
          const collect = (id) => {
            banned.add(id)
            for (const n of nodes) if (n.parentId === id) collect(n.id)
          }
          collect(modal.id)
          return [{ id: 0, label: '（根级）', depth: 0 }].concat(nodes
            .filter(n => !banned.has(n.id) && n.id !== frameworkId)
            .map(n => {
              let depth = 0
              let cur = n.parentId
              while (cur && byId.has(cur)) { depth++; cur = byId.get(cur).parentId }
              return { id: n.id, label: n.title || `#${n.id}`, depth }
            }))
        }, [modal, nodes, frameworkId])

        const skel = snapshot ? snapshot.skeleton : null
        const budget = snapshot ? snapshot.config.skeletonBudgetTokens : 20000
        const tokPct = skel && budget ? Math.min(100, (skel.tokens / budget) * 100) : 0
        const meterClass = skel && skel.truncated ? ' full' : (tokPct > 75 ? ' warn' : '')

        /* ---------------- render ---------------- */

        function renderResults() {
          return h('div', { className: 'dshp-results' },
            results.length === 0
              ? h('div', { className: 'dshp-emptyBody', style: { padding: '18px 10px' } }, '没有匹配的节点')
              : results.map(r => {
                  const st = r.type ? (TYPE_STYLE[r.type] || UNKNOWN_TYPE) : UNKNOWN_TYPE
                  return h('div', {
                    key: r.id,
                    className: 'dshp-resItem',
                    onClick: () => { setSearch(''); selectNode(r.id) },
                  },
                    h('span', { className: 'dshp-dot dshp-resDot', style: { background: st.color } }),
                    h('div', { style: { minWidth: 0 } },
                      h('div', { className: 'dshp-resTitle' }, r.title || '(未命名)'),
                      h('div', { className: 'dshp-resPath' }, r.path),
                    ),
                  )
                }),
          )
        }

        function renderDetail(cardMode) {
          if (!selected) {
            return h('div', { className: 'dshp-empty' },
              h('span', { className: 'dshp-emptyIcon' }, h(Icon, { name: 'tree', size: 26 })),
              h('div', { className: 'dshp-emptyTitle' }, '先读标准，再建第一个域'),
              h('div', { className: 'dshp-emptyBody' },
                '_framework 里是《通用框架》：4 种数据形态、4 层树、统一节点格式、三个归档问题。看完从 hosts / services / projects / persons / events / tasks / inbox 里挑一个开始。'),
              h('button', { className: 'dshp-btn primary', onClick: () => { if (frameworkId) selectNode(frameworkId) } },
                h(Icon, { name: 'lock', size: 13 }), '打开 _framework'),
            )
          }
          return h(React.Fragment, null,
            h('div', { className: 'dshp-detailHead' },
              h('div', { className: 'dshp-crumb', title: crumbSegs.join(' / ') },
                crumbSegs.map((seg, i) => h(React.Fragment, { key: i },
                  i > 0 ? h('span', { style: { opacity: .55 } }, '/') : null,
                  h('span', { className: 'dshp-crumbSeg' }, seg),
                )),
              ),
              h('div', { className: 'dshp-field' },
                h('input', {
                  ref: titleRef,
                  className: 'dshp-titleInput',
                  value: draft.title,
                  disabled: selectedId === frameworkId,
                  placeholder: '节点标题',
                  onChange: (e) => { setDraft({ ...draft, title: e.target.value }); setDirty(true) },
                }),
                selectedId === frameworkId
                  ? h('span', { className: 'dshp-chip', style: { background: FRAMEWORK_STYLE.bg, color: FRAMEWORK_STYLE.color, borderColor: 'var(--p-warn-line)' } },
                      h(Icon, { name: 'lock', size: 11 }), '只读标准')
                  : h('span', {
                      className: 'dshp-chip',
                      style: {
                        background: (TYPE_STYLE[selectedType] || UNKNOWN_TYPE).bg,
                        color: (TYPE_STYLE[selectedType] || UNKNOWN_TYPE).color,
                      },
                    },
                      h('span', { className: 'dshp-dot', style: { background: (TYPE_STYLE[selectedType] || UNKNOWN_TYPE).color } }),
                      (TYPE_STYLE[selectedType] || UNKNOWN_TYPE).label),
                dirty ? h('span', { className: 'dshp-chip', style: { background: 'var(--p-warn-soft)', color: 'var(--p-warn)', borderColor: 'var(--p-warn-line)' } }, '未保存') : null,
                cardMode
                  ? h('button', { className: 'dshp-btn icon', title: '收起详情', onClick: () => setDetailOpen(false) },
                      h(Icon, { name: 'close', size: 15 }))
                  : null,
              ),
              h('div', { className: 'dshp-meta' },
                h('b', null, `#${selected.id}`),
                ` · 更新于 ${fmtTime(selected.updatedAt)} · 子树 ${countSubtree(selected.id)} 个节点`),
            ),
            h('div', { className: 'dshp-editor' },
              selectedId === frameworkId
                ? h('div', { className: 'dshp-notice' },
                    h(Icon, { name: 'lock', size: 13 }),
                    h('span', null, '这是固定的《感知档案通用框架》（随插件版本换代），全体只读：不可改名、不可删除、不可加子节点。'),
                  )
                : null,
              h('textarea', {
                className: 'dshp-content',
                value: draft.content,
                readOnly: selectedId === frameworkId,
                spellCheck: false,
                placeholder: '- type: object\n- summary: 一句话说明现状\n- updated: 2026-11-27 | source: manual | confidence: high',
                onChange: (e) => { setDraft({ ...draft, content: e.target.value }); setDirty(true) },
              }),
            ),
            h('div', { className: 'dshp-actions' },
              selectedId === frameworkId
                ? h('span', { className: 'dshp-hint' }, '标准节点不可编辑；在根级或别的节点下新建自己的域。')
                : h(React.Fragment, null,
                    h('button', { className: 'dshp-btn primary', disabled: busy || !dirty, onClick: () => void save() },
                      h(Icon, { name: 'save', size: 13 }), '保存'),
                    h('button', { className: 'dshp-btn', disabled: busy, onClick: () => void createNode(selectedId) },
                      h(Icon, { name: 'plus', size: 13, strokeWidth: 2.4 }), '子节点'),
                    h('button', { className: 'dshp-btn', disabled: busy, onClick: askMove },
                      h(Icon, { name: 'move', size: 13 }), '移动到…'),
                    h('span', { className: 'dshp-grow' }),
                    h('button', { className: 'dshp-btn danger', disabled: busy, onClick: askDelete },
                      h(Icon, { name: 'archive', size: 13 }), '归档'),
                  ),
            ),
          )
        }

        return h('div', { className: 'dshp-root' },
          h('div', { className: 'dshp-header' },
            h('button', {
              className: 'dshp-btn icon', title: '返回会话',
              onClick: () => ctx.layout.selectPanel(null),
            }, h(Icon, { name: 'back', size: 16 })),
            h('div', { className: 'dshp-brand' },
              h('span', { className: 'dshp-brandIcon' }, h(Icon, { name: 'tree', size: 16 })),
              h('span', { className: 'dshp-title' }, '感知档案树'),
              snapshot ? h('span', { className: 'dshp-sub' }, `${snapshot.stats.nodeCount} 个节点`) : null,
            ),
            h('span', { className: 'dshp-spacer' }),
            h('div', { className: 'dshp-seg' },
              h('button', {
                className: `dshp-segBtn${mode === 'graph' ? ' on' : ''}`,
                onClick: () => setMode('graph'),
              }, '图谱'),
              h('button', {
                className: `dshp-segBtn${mode === 'list' ? ' on' : ''}`,
                onClick: () => setMode('list'),
              }, '列表'),
            ),
            h('div', { className: 'dshp-searchWrap' },
              h('span', { className: 'dshp-searchIcon' }, h(Icon, { name: 'search', size: 14 })),
              h('input', {
                ref: searchRef,
                className: 'dshp-search',
                placeholder: '搜索标题或正文',
                value: search,
                onChange: (e) => setSearch(e.target.value),
              }),
              search
                ? h('button', { className: 'dshp-searchClear', title: '清空', onClick: () => setSearch('') },
                    h(Icon, { name: 'close', size: 12, strokeWidth: 2.2 }))
                : null,
            ),
            h('span', { className: 'dshp-vr' }),
            h('button', {
              className: 'dshp-btn primary',
              disabled: busy || !snapshot,
              onClick: () => void createNode(selected && selectedId !== frameworkId ? selectedId : 0),
            }, h(Icon, { name: 'plus', size: 13, strokeWidth: 2.4 }), '新建'),
            h('button', { className: 'dshp-btn', onClick: () => void openArchive() },
              h(Icon, { name: 'archive', size: 14 }),
              `归档 ${snapshot ? snapshot.stats.archiveCount : 0}`),
          ),

          h('div', { className: 'dshp-body' },
            mode === 'graph'
              ? h(React.Fragment, null,
                  renderGraph(),
                  search.trim() ? h('div', { className: 'dshp-searchPanel' }, renderResults()) : null,
                  selected && detailOpen
                    ? h('div', { className: 'dshp-detailCard' }, renderDetail(true))
                    : (search.trim() ? null : h('div', { className: 'dshp-graphHint' }, '点节点看详情 · 拖动平移 · 滚轮缩放 · 双击折叠')),
                )
              : h('div', { className: 'dshp-split', ref: splitRef },
                  h('div', { className: 'dshp-left', style: { width: `${treeWidth}%` } },
                    h('div', { className: 'dshp-paneHead' },
                      h('span', { className: 'dshp-paneLabel' }, search.trim() ? '搜索结果' : '知识树'),
                      h('span', { className: 'dshp-paneCount' },
                        search.trim() ? results.length : (snapshot ? snapshot.stats.nodeCount : 0)),
                    ),
                    search.trim()
                      ? renderResults()
                      : h('div', { className: 'dshp-tree' },
                          snapshot
                            ? renderRows(0, 0)
                            : h('div', { className: 'dshp-emptyBody', style: { padding: '18px 10px' } }, '加载中…'),
                        ),
                  ),
                  h('div', { className: 'dshp-resizer', onMouseDown: () => { dragRef.current = true } }),
                  h('div', { className: 'dshp-right' }, renderDetail(false)),
                ),
          ),

          h('div', { className: 'dshp-footer' },
            h('span', { className: 'dshp-stat' }, '节点', h('b', null, snapshot ? snapshot.stats.nodeCount : 0)),
            h('span', { className: 'dshp-stat' }, '归档', h('b', null, snapshot ? snapshot.stats.archiveCount : 0)),
            h('span', { className: 'dshp-spacer' }),
            h('span', { className: 'dshp-stat' },
              '骨架', h('b', null, `${skel ? skel.shown : 0}/${skel ? skel.total : 0}`),
              ` · ${skel ? skel.tokens : 0} tok`),
            h('span', { className: 'dshp-meter', title: `预算 ${budget} tok` },
              h('span', { className: `dshp-meterFill${meterClass}`, style: { width: `${Math.max(tokPct, 1.5)}%` } })),
          ),

          archiveOpen ? h('div', { className: 'dshp-overlay', onMouseDown: (e) => { if (e.target === e.currentTarget) setArchiveOpen(false) } },
            h('div', { className: 'dshp-drawer' },
              h('div', { className: 'dshp-drawerHead' },
                h('span', { className: 'dshp-modalIcon', style: { background: 'var(--p-bg-sunk)', color: 'var(--p-fg2)' } },
                  h(Icon, { name: 'archive', size: 14 })),
                h('span', { className: 'dshp-drawerTitle' }, '归档'),
                h('span', { className: 'dshp-paneCount' }, `${archiveTotal} 条`),
                h('span', { className: 'dshp-spacer' }),
                h('button', { className: 'dshp-btn icon', title: '关闭', onClick: () => setArchiveOpen(false) },
                  h(Icon, { name: 'close', size: 15 })),
              ),
              h('div', { className: 'dshp-drawerBody' },
                archiveRows.length === 0
                  ? h('div', { className: 'dshp-empty', style: { padding: '40px 20px' } },
                      h('span', { className: 'dshp-emptyIcon' }, h(Icon, { name: 'archive', size: 24 })),
                      h('div', { className: 'dshp-emptyTitle' }, '归档是空的'),
                      h('div', { className: 'dshp-emptyBody' }, '被归档的子树会出现在这里，随时可以恢复。'),
                    )
                  : archiveRows.map(row => h('div', { key: row.id, className: 'dshp-archRow' },
                      h('div', { className: 'dshp-archPath' }, row.path || row.title || `#${row.nodeId}`),
                      h('div', { className: 'dshp-archMeta' }, `${row.nodeCount} 个节点 · 归档于 ${fmtTime(row.deletedAt)}`),
                      h('div', { className: 'dshp-archActions' },
                        h('button', { className: 'dshp-btn', disabled: busy, onClick: () => void restoreRow(row) },
                          h(Icon, { name: 'restore', size: 13 }), '恢复'),
                        h('button', { className: 'dshp-btn danger', disabled: busy, onClick: () => setModal({ kind: 'purge', row, confirm: '' }) },
                          h(Icon, { name: 'trash', size: 13 }), '彻底删除'),
                      ),
                    )),
              ),
            ),
          ) : null,

          /* -------- modals -------- */
          modal && modal.kind === 'delete' ? h(Modal, {
            title: '归档这棵子树？', icon: 'archive', tone: 'accent', onClose: () => setModal(null),
          },
            h('div', { className: 'dshp-modalBody' },
              `“${modal.title}”及其 ${modal.count} 个节点会移入归档，可随时恢复。不会真正删除。`),
            h('div', { className: 'dshp-modalFoot' },
              h('button', { className: 'dshp-btn', onClick: () => setModal(null) }, '取消'),
              h('button', { className: 'dshp-btn primary', disabled: busy, onClick: () => void doDelete() }, '确认归档'),
            ),
          ) : null,

          modal && modal.kind === 'move' ? h(Modal, {
            title: '移动到…', icon: 'move', tone: 'accent', onClose: () => setModal(null),
          },
            h('div', { className: 'dshp-modalBody' },
              '选择新的父节点（不能移到自己的子树里）。'),
            h('div', { className: 'dshp-modalBody', style: { paddingTop: 0 } },
              h('select', {
                className: 'dshp-select',
                value: modal.parent,
                onChange: (e) => setModal({ ...modal, parent: Number(e.target.value) }),
              }, moveOptions.map(o => h('option', { key: o.id, value: o.id }, `${'　'.repeat(o.depth)}${o.label}`))),
            ),
            h('div', { className: 'dshp-modalFoot' },
              h('button', { className: 'dshp-btn', onClick: () => setModal(null) }, '取消'),
              h('button', { className: 'dshp-btn primary', disabled: busy, onClick: () => void doMove() }, '移动'),
            ),
          ) : null,

          modal && modal.kind === 'purge' ? h(Modal, {
            title: '彻底删除（不可恢复）', icon: 'trash', tone: 'danger', onClose: () => setModal(null),
          },
            h('div', { className: 'dshp-modalBody' },
              `将从归档中永久删除“${modal.row.path || modal.row.title}”（${modal.row.nodeCount} 个节点）。此操作不可撤销。`),
            h('div', { className: 'dshp-modalBody', style: { paddingTop: 0 } },
              h('input', {
                className: 'dshp-input',
                value: modal.confirm,
                placeholder: '输入「删除」以确认',
                onChange: (e) => setModal({ ...modal, confirm: e.target.value }),
                onKeyDown: (e) => { if (e.key === 'Enter' && modal.confirm === '删除') void doPurge() },
              }),
            ),
            h('div', { className: 'dshp-modalFoot' },
              h('button', { className: 'dshp-btn', onClick: () => setModal(null) }, '取消'),
              h('button', { className: 'dshp-btn danger', disabled: busy || modal.confirm !== '删除', onClick: () => void doPurge() }, '永久删除'),
            ),
          ) : null,

          modal && modal.kind === 'discard' ? h(Modal, {
            title: '放弃未保存的修改？', icon: 'alert', tone: 'warn', onClose: () => setModal(null),
          },
            h('div', { className: 'dshp-modalBody' },
              '当前节点有改动还没保存，切换过去会丢掉这些改动。'),
            h('div', { className: 'dshp-modalFoot' },
              h('button', { className: 'dshp-btn', onClick: () => setModal(null) }, '继续编辑'),
              h('button', {
                className: 'dshp-btn primary',
                onClick: () => { const id = modal.id; setModal(null); doSelect(id) },
              }, '丢弃并切换'),
            ),
          ) : null,

          toast ? h('div', { className: 'dshp-toast' },
            h(Icon, { name: 'check', size: 14, strokeWidth: 2.4 }),
            h('span', null, toast)) : null,
        )
      }

      ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID }, PerceptionPage))
      ctx.slots.inject('sidebar.panellist.actions', () => ctx.slots.register({
        name: 'sidebar.panellist.actions',
        id: 'dsh-perception.open',
        order: 50,
        label: () => '感知档案',
      }, MoreRow))
    }

    exports.apply = apply
    exports.inject = inject
    exports.name = 'dsh-perception'
    return module.exports
  },
})

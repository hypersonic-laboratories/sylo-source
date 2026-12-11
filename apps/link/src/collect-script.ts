// What `/c.js` serves: the whole snippet, plain JavaScript with no dependency. It sends the page's path (never its query), the referrer's
// domain, the campaign tags and the window's width to the `/c` of the host it was loaded from, and stops short for Do Not Track or Global
// Privacy Control. It reads and writes no cookie and no storage.
export const PAGE_VIEW_SCRIPT = `(function(){
var s=document.currentScript,n=navigator;
if(!s||n.doNotTrack==="1"||n.globalPrivacyControl)return;
var l=location,q=new URLSearchParams(l.search),h="";
try{h=new URL(document.referrer).hostname}catch(e){}
var b={p:l.pathname,r:h===l.hostname?"":h,w:innerWidth};
["source","medium","campaign"].forEach(function(k){var v=q.get("utm_"+k);if(v)b[k[0]]=v});
n.sendBeacon(new URL("/c",s.src).href,JSON.stringify(b));
})();
`;

// webai-bridge-ask-src.js —— 网页版 AI 的「输入并提交」注入脚本（2026-12-07 从 webai-bridge.js 拆出）
//
// 这个函数只做一件事：把问题写进网页版聊天框并点发送。返回的是要在 guest 页面里跑的字符串，
// 不依赖 webai-bridge.js 闭包里的任何状态（只吃 text 参数）。
// 加载顺序：renderers-review-tools.js 先注入本文件，onload 后再注入 webai-bridge.js。

function webaiAskSrc(text) {
    return '(async function(){' +
      'var t=' + JSON.stringify(String(text)) + ';' +
      'function vis(e){if(!e)return false;var r=e.getBoundingClientRect();if(r.width<5||r.height<5)return false;' +
      'var s=getComputedStyle(e);return s.visibility!=="hidden"&&s.display!=="none"&&s.opacity!=="0";}' +
      'function pick(sel){var a=[].slice.call(document.querySelectorAll(sel)).filter(vis);return a.length?a[a.length-1]:null;}' +
      // ★ 聊天框定位（v3.12）：**按几何位置选**，不再"取 DOM 里最后一个"。
      //   实测教训：网页版页面里还有"搜索/工具/侧栏"等别的输入框，按 DOM 顺序取最后一个会打到错的框上
      //   （表现：字打得进去、页面也动了，但回答区永远是页面自带文案）。聊天框的铁律＝**视口底部 + 水平居中 + 宽度大**。
      'var vw=innerWidth,vh=innerHeight;' +
      'function mk(e,r,ph,s){return{e:e,s:s,r:r,ph:ph};}' +
      'function score(e){var r=e.getBoundingClientRect();if(r.width<60||r.height<12)return null;' +
      '  if(r.bottom<vh*0.18||r.top>vh)return null;' +
      '  var cx=r.left+r.width/2;' +
      '  var bot=Math.max(0,r.bottom)/Math.max(1,vh);' +
      '  var cen=1-Math.abs(cx-vw/2)/Math.max(1,vw/2);' +
      '  var ph=((e.getAttribute&&e.getAttribute("placeholder"))||"")+" "+((e.getAttribute&&e.getAttribute("aria-label"))||"");' +
      // 搜索框一票否决：它常被 dock 在页面底部、几何分甚至比聊天框还高（实测 1318 > 1298）⇒ 光扣分不够，直接不给分。
      // 网页版聊天框的占位符是"给 X 发送消息 / 输入你的问题"，带"搜索"的多半是站内搜索。全部候选都被否掉时才用它兜底。
      '  if(/搜索|search/i.test(ph))return null;' +
      '  var s=bot*1000+cen*400+Math.min(300,r.width/4);' +
      '  return mk(e,r,ph,s);}' +
      'var raw=[].slice.call(document.querySelectorAll(\'textarea,[contenteditable="true"],input[type="text"]\')).filter(vis);' +
      'var ranked=[],loose=[];' +
      'for(var qi=0;qi<raw.length;qi++){var sc=score(raw[qi]);if(sc)ranked.push(sc);' +
      '  else{var rl=raw[qi].getBoundingClientRect();if(rl.width>=40&&rl.height>=10)loose.push(mk(raw[qi],rl,(raw[qi].getAttribute&&raw[qi].getAttribute("placeholder"))||"",rl.top));}}' +
      // 放宽档：几何判据全没过（站点布局怪、窗口被缩得很小）时用；**绝不退回"DOM 里最后一个"**（实测那样会打到搜索框）
      'ranked.sort(function(a,b){return b.s-a.s;});' +
      'if(!ranked.length){ranked=loose.sort(function(a,b){return b.s-a.s;});}' +
      'var box=ranked.length?ranked[0].e:(pick("textarea")||pick(\'[contenteditable="true"]\')||pick(\'input[type="text"]\'));' +
      'var boxInfo=ranked.slice(0,3).map(function(x){return (x.e.tagName||"")+(x.e.isContentEditable?"[ce]":"")+" "+(x.ph||"(无占位符)")+" "+Math.round(x.r.width)+"x"+Math.round(x.r.height)+"@y"+Math.round(x.r.top)+"#"+Math.round(x.s);});' +
      'if(!box)return{ok:false,err:"页面上找不到输入框（站点改版了？先手动在那个窗口里发一条试试）",cands:(function(){try{var a=[].slice.call(document.querySelectorAll(\'textarea,[contenteditable="true"],input[type="text"]\'));' +
      'var o=[];for(var i=0;i<a.length&&o.length<4;i++){var r=a[i].getBoundingClientRect();o.push((a[i].tagName||"")+(a[i].isContentEditable?"[ce]":"")+" "+Math.round(r.width)+"x"+Math.round(r.height)+"@y"+Math.round(r.top)+" "+(vis(a[i])?"可见":"不可见"));}return o;}catch(e){return[];}})()};' +
      'var before=String((document.body&&document.body.innerText)||"");' +
      // ★v3.20★ 还要单独记下**输入框自己当时那份文本**：后面 grew() 要把输入框的增减从整页字数里减掉，
      //   否则"打字进去"本身就会让整页字数上涨 ⇒ 被当成"页面长出了内容"（⚠ 豆包就是这么空了 300 秒的）。
      'var beforeBox=String(((box.isContentEditable?(box.innerText||""):(box.value||""))||""));' +
      'var typed=false,polluted=false;' +
      'try{box.setAttribute("data-webai-box","1");}catch(e){}' +          // ★v3.21★ 给输入框打个记号：读页面文本时要把"输入框自己那份"切掉（见 readSrc）
      // ⛔ 这一行原来**行首多了一个 `+`**（v3.21 手误）：`'…' + +'try{…}'` 里的第二个 `+` 是一元运算符，
      //   把字符串转成了 **NaN** ⇒ 生成的注入脚本变成 `NaNbox.focus();` ⇒ 页面 ReferenceError: NaNbox is not defined
      //   ⇒ Electron 把它包成 `GUEST_VIEW_MANAGER_CALL` ⇒ 豆包/DeepSeek **从 v3.21 起就再也打不进字**，
      //   而 `[[peek]]` 照常（它不走这段）⇒ 我一路误判成"guest 死了 / 站点改版"。`node --check` 抓不到（语法合法）。
      'box.focus();' +
      // 打字的正确姿势（实测踩坑两轮才定下来）：
      //  ① 内容可编辑框要"先全选、再 insertText" —— 直接 insertText 是插到光标处，上次没发出去的内容会跟这次粘成一条；
      //  ② 但全选必须用 **execCommand("selectAll")**（编辑器自己认），不能用 Range.selectNodeContents ——
      //     后者会把选区落到 ProseMirror 编辑区外面，insertText 直接变空操作（实测：文字压根没进框，白等 100 秒）。
      'if(box.isContentEditable){' +
      '  try{box.focus();document.execCommand("selectAll",false,null);document.execCommand("insertText",false,t);}catch(e){}' +
      '  typed=!!(box.innerText&&box.innerText.indexOf(t.slice(0,8))>=0);' +
      '  if(!typed){' +                                                     // 兜底 1：不带全选，直接 insertText（老路子）
      '    try{box.focus();box.dispatchEvent(new InputEvent("beforeinput",{bubbles:true,cancelable:true,inputType:"insertText",data:t}));}catch(e){}' +
      '    try{document.execCommand("insertText",false,t);}catch(e){}' +
      '    typed=!!(box.innerText&&box.innerText.indexOf(t.slice(0,8))>=0);}' +
      '  if(!typed){' +                                                     // 兜底 2：直接写 textContent + 派发 input（会破坏编辑器状态，但至少能进去）
      '    try{box.textContent=t;box.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"insertText",data:t}));}catch(e){}' +
      '    typed=!!(box.innerText&&box.innerText.indexOf(t.slice(0,8))>=0);}' +
      '  if(typed)polluted=((box.innerText||"").length-t.length)>60;' +
      '}else{' +
      '  var proto=box.constructor&&box.constructor.prototype;' +
      '  var d=proto&&Object.getOwnPropertyDescriptor(proto,"value");' +
      '  if(d&&d.set){d.set.call(box,t);}else{box.value=t;}' +              // 原生 setter = 整体替换，天然覆盖旧值
      '  box.dispatchEvent(new Event("input",{bubbles:true}));' +
      '  box.dispatchEvent(new Event("change",{bubbles:true}));' +
      '  typed=true;polluted=((box.value||"").length-t.length)>60;' +
      '}' +
      // 打字失败时必须把"候选框 + 打分"带回去 —— 否则只能靠用户截图猜（实测 Kimi 就是这样卡住的）
      'var why=function(){try{var o=["选中："+(boxInfo[0]||"?")];' +
      'var a=[].slice.call(document.querySelectorAll(\'textarea,[contenteditable="true"],input[type="text"]\'));' +
      'for(var i=0;i<a.length&&o.length<5;i++){var e=a[i];if(e===box)continue;var r=e.getBoundingClientRect();' +
      'o.push("另："+(e.tagName||"")+(e.isContentEditable?"[ce]":"")+" "+Math.round(r.width)+"x"+Math.round(r.height)+"@y"+Math.round(r.top)+" "+(vis(e)?"可见":"不可见")+" "+(((e.getAttribute&&e.getAttribute("placeholder"))||"").slice(0,14)));}return o.join("；");}catch(e){return"";}};' +
      'if(!typed)return{ok:false,err:"文字没能打进输入框（编辑器改版了？先在那个窗口手动发一条试试）",cands:why()};' +
      // 发送：① 回车（多数站点）② 还留在框里 ⇒ 用**几何位置**点输入框右下角那个按钮（DeepSeek 的发送键是纯 SVG 图标，
      // 没有文字也没有 aria-label，按"发送/send"关键词找必然找不到 —— 实测"文字进了框但没发出去"就是这么来的）
      // ③ 再不行就提交它所在的 form。最后**当场验证框是否已清空**，没发出去就立刻上报，别白等满超时。
      'var sent=function(){var now=box.isContentEditable?(box.innerText||""):(box.value||"");return !(now&&now.indexOf(t.slice(0,8))>=0);};' +
      // ★grew（2026-09-23 千问/智谱修复）：发完框不清空的站（通义/智谱实测），sent() 永远假 ⇒ 页面上真的长出 ≥40 字才是硬证据。
      // ★v3.20★ 但**必须把输入框自己那份减掉**：整页 innerText 里包含输入框里的字，往里打字 = 整页涨同样多 ⇒
      //   09-23 起 grew() 一直在"打字"这一步就返回 true（实测豆包：把 302 字的指令打进去 ⇒ grew 立刻真 ⇒
      //   下面 `if(!sent()&&!grew())tryBtn()` **一次都没去点发送键** ⇒ 那条指令到 09-26 还躺在框里没发出去、
      //   任务白等满 300 秒）。现在两侧都扣掉输入框的文本（前的 beforeBox、现在的 bx），只有"框外面真的长了字"才算发出去。
      // ★2026-09-30★ grew 还要**要求"我的问话真的出现在框外面"**：原来只看"整页长了 ≥40 字"，
      //   而"点错一个工具键把面板打开"也会长几百字 ⇒ 被判成"发出去了"（通义当天就这么假成功过：
      //   问题还躺在框里、返回的却是 PPT 模板墙）。问话发出去一定会在消息区回显 ⇒ 拿它当硬证据。
      'var grew=function(){try{var now=String((document.body&&document.body.innerText)||"");' +
      'var bx=String(((box.isContentEditable?(box.innerText||""):(box.value||""))||""));' +
      'if((now.length-bx.length)-Math.max(0,before.length-beforeBox.length)<40)return false;' +
      'var outside=bx?now.split(bx).join(""):now;' +
      'var q=String(t||"").slice(0,10);' +
      'return !q||outside.indexOf(q)>=0;}catch(e){return false;}};' +
      'var kd=function(ty){box.dispatchEvent(new KeyboardEvent(ty,{bubbles:true,cancelable:true,key:"Enter",code:"Enter",keyCode:13,which:13}));};' +
      // ★2026-09-30★ 点一下要"像人"：有些站点的按钮只认 pointerdown/mousedown 那一串（只派 click 会被它的
      //   手势判据丢掉）⇒ 统一走 clickHard：pointerdown → mousedown → pointerup → mouseup → click（中心点坐标）。
      'var clickHard=function(e){try{var r=e.getBoundingClientRect();var o={bubbles:true,cancelable:true,composed:true,' +
      'clientX:Math.round(r.left+r.width/2),clientY:Math.round(r.top+r.height/2),button:0};var P=window.PointerEvent,M=window.MouseEvent;' +
      'if(P){e.dispatchEvent(new P("pointerdown",o));}e.dispatchEvent(new M("mousedown",o));' +
      'if(P){e.dispatchEvent(new P("pointerup",o));}e.dispatchEvent(new M("mouseup",o));e.dispatchEvent(new M("click",o));' +
      '}catch(x){try{e.click();}catch(y){}}};' +
      'var tryBtn=function(){' +
      '  if(sent())return true;' +
      '  var br=box.getBoundingClientRect();var cands=[];' +
      // ★2026-09-30★ **不再"几何撒网"点键**。当天通义实测的教训：输入框右端那一排工具键里有「AI生图」「代码」
      //   （`BUTTON|AI生图|78x32`、`BUTTON|代码|64x32`，位置就在发送键左边一点点）⇒ 按坐标撒网点下去，
      //   **站点真会弹出「千问创作」新窗口**（用户当天投诉"你每次都会打开一堆这个窗口"就是这么来的），
      //   而且点开面板还会让整页字数暴涨、被 grew 误判成"发出去了"。
      //   现在的铁律：**只点"名字里明说是发送"的键**（aria-label/title/文字含 发送|提交|send|submit）。
      //   名字找不到发送键 ⇒ **一个字都不点**，直接交回宿主走真键盘通道（宿主会给真输入 + 真回车）。
      '  var all=[].slice.call(document.querySelectorAll("button,[role=button],a,[class*=send],[class*=submit]"));' +
      '  for(var i=0;i<all.length;i++){var e=all[i];' +
      '    if(e===box||box.contains(e))continue;' +
      '    var r=e.getBoundingClientRect();' +
      '    if(r.width<8||r.height<8||r.width>280||r.height>280)continue;' +
      '    var st=getComputedStyle(e);if(st.visibility==="hidden"||st.display==="none")continue;' +
      '    var cx=r.left+r.width/2,cy=r.top+r.height/2;' +
      '    if(cx<br.left+br.width*0.35||cy<br.top-80||cy>br.bottom+520)continue;' +      // 只认输入框那一行往右、往下这一片
      '    var nm=((e.getAttribute("aria-label")||"")+" "+(e.getAttribute("title")||"")+" "+(e.textContent||"")+" "+String(e.className||""));' +
      '    if(!/send|发送|提交|submit/i.test(nm))continue;' +                            // ← 铁律：没明说"发送"的键一律不点
      '    cands.push({e:e,d:Math.abs(cx-br.right)+Math.abs(cy-br.bottom)});}' +
      '  cands.sort(function(a,b){return a.d-b.d;});' +
      '  for(var j=0;j<cands.length&&j<3;j++){try{clickHard(cands[j].e);}catch(e){}if(sent()||grew())return true;}' +
      // 唯一保留的"看图点键"：**只认无文字的图标键**（发送键常是纯图标、没有 aria），且它在框右端那一小块、
      // 且鼠标形态不是 not-allowed（禁用态）。有文字的键（AI生图/代码/更多/千问创作…）**绝不碰**。
      '  var pts2=[[br.right-22,br.top+br.height*0.6],[br.right-22,br.bottom+18]];' +
      '  for(var p2=0;p2<pts2.length;p2++){try{var el2=document.elementFromPoint(pts2[p2][0],pts2[p2][1]);' +
      'var cl2=(el2&&el2.closest)?(el2.closest("button,[role=button]")||el2):el2;' +
      'if(!cl2||cl2===box||box.contains(cl2))continue;' +
      'if(String(cl2.textContent||"").trim())continue;' +
      'if(getComputedStyle(cl2).cursor==="not-allowed")continue;' +
      'clickHard(cl2);if(sent()||grew())return true;}catch(e){}}' +
      '  var fm=box.closest&&box.closest("form");' +
      '  if(fm&&!sent()){try{if(fm.requestSubmit)fm.requestSubmit();else fm.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));}catch(e){}}' +
      '  return sent();};' +
      'var kdc=function(){box.dispatchEvent(new KeyboardEvent("keydown",{bubbles:true,cancelable:true,key:"Enter",code:"Enter",keyCode:13,which:13,ctrlKey:true}));};' +
      'var sl=function(ms){return new Promise(function(r){setTimeout(r,ms)});};' +
      // ★2026-09-30★ 打字之后先问一句"发送键现在是可用还是禁用"——**站点有没有认下我打的字，全看这个**。
      //   通义实测：字显示在框里、键却一直 `disabled / cursor:not-allowed`（内部状态为空）⇒ 这时合成回车、
      //   点键都是白费（还可能点到工具键弹窗），所以**禁用态时一次都不点**，直接把 stNow 带回宿主走真键盘通道。
      'var stNow=(function(){try{var a=document.querySelectorAll("button,[role=button],[class*=send],[class*=submit]");' +
      'for(var i=0;i<a.length;i++){var n=((a[i].getAttribute("aria-label")||"")+" "+(a[i].className||"")+" "+(a[i].textContent||""));' +
      'if(!/send|发送|提交/i.test(n))continue;return (a[i].disabled||(a[i].getAttribute&&a[i].getAttribute("aria-disabled")==="true"))?"禁用":"可用";}return "没找到";}catch(e){return "?";}})();' +
      'kd("keydown");kd("keypress");kd("keyup");' +
      // ★2026-09-30★ 效率：不再无条件走 2.5 秒固定节拍 ——
      //   ① 合成回车**当场就成了**（`sent()` / `grew()` 为真）⇒ 立刻返回，省 ~2.2 秒（deepseek/豆包/智谱都吃这条）；
      //   ② `sendState==='禁用'`（站点没认下注入的字）⇒ 补按 / 补点**必然无效**，等 0.2 秒确认就走人，
      //      把时间让给宿主的真键盘通道（通义整单实测因此再省 ~2 秒）。
      'await sl(350);' +
      'if(!sent()&&!grew()){' +
      '  if(stNow!=="禁用"){' +
      '    await sl(350); if(!sent()&&!grew())tryBtn();' +
      '    await sl(900); if(!sent()&&!grew())tryBtn();' +
      '    await sl(400); if(!sent()&&!grew())kdc();' +
      '    await sl(500);' +
      '  } else { await sl(200); }' +
      '}' +
      'return{ok:true,sent:sent()||grew(),polluted:polluted,where:(box.tagName||"")+(box.isContentEditable?"[ce]":""),' +
      // ★nowLen（v3.17）：发送尝试之后的**当前整页字数**，配合 len（发问前字数）就能判断"页面是不是真长出了东西"。
      // 为什么需要它：`sent()` 用的判据是"输入框变空了"，而**通义/智谱发出去之后框里仍然留着问话** ⇒ 被判成没发出去，
      //   于是桥一路补按、最后抛错（实测 2026-09-23：通义 8s 就报"问话没能发出去"，其实它可能已经发出去了）。
      //   页面有没有长字才是硬证据：长出 ≥60 字 ⇒ 一定发出去并且开始答了。
      'pageLen:(function(){try{return String((document.body&&document.body.innerText)||"").length;}catch(e){return -1;}})(),' +
      // ★2026-09-30★ 发送键当时是"可用"还是"禁用"：**这就是"站点有没有认下我打的字"的判据**。
      //   通义实测：注入的字显示在框里，但发送键一直是 `disabled / cursor:not-allowed`（站点内部状态为空）
      //   ⇒ 宿主一看是"禁用"就直接跳去真键盘通道，不再浪费 6 秒试合成回车/点击。
      'sendState:stNow,boxInfo:boxInfo,nBox:ranked.length,len:before.length,before:before.slice(-6000),' +
      // 发不出去时把"输入框右下方附近的元素"原样带回去（tag.class|aria-label|尺寸@相对坐标|disabled）——
      // 这样下一轮不用猜发送键长什么样（实测通义就是靠这个才看清：它的输入区带"AI生图/参考图/比例"模式切换）
      // ★2026-09-30★ 现场清单要能看见**发送键**：以前只收"框左下 ±400px 内 DOM 顺序前 10 个"，
      //   通义这种"框下方一长排工具键（＋/快速/工作助理/PPT创作/更多）＋ 发送键在最右端"的站，
      //   发送键**永远被前 10 个工具键挤掉** ⇒ 报错里看不到它、也没法一眼分清"没找到键"还是"键是禁用态"。
      //   现在：① 每个候选上溯到可点容器（button/[role=button]/a），排除 svg/path 叶子；
      //        ② 框那一行的**右半段**优先，再补框下方；③ 带 `|DISABLED` 标记；④ 再用 elementFromPoint 在
      //        "框右下角"探三针（发送键常是无文字无 aria 的图标键，DOM 顺序排得很后，只有探针能找到它）。
      'btns:(function(){try{var br=box.getBoundingClientRect();var out=[];' +
      'var push=function(e,tag){if(!e||e===box||box.contains(e))return;var r=e.getBoundingClientRect();' +
      'if(r.width<8||r.height<8)return;var st=getComputedStyle(e);if(st.display==="none"||st.visibility==="hidden")return;' +
      'var s=(e.tagName||"")+"."+String(e.className||"").slice(0,34)+"|"+((e.getAttribute&&(e.getAttribute("aria-label")||e.getAttribute("title")))||"")+"|"+' +
      'Math.round(r.width)+"x"+Math.round(r.height)+"@("+Math.round(r.left-br.left)+","+Math.round(r.top-br.top)+")"+(tag?"|"+tag:"")' +
      '+((e.disabled||(e.getAttribute&&e.getAttribute("aria-disabled")==="true"))?"|DISABLED":"");' +
      'if(out.indexOf(s)<0)out.push(s);};' +
      'var up=function(e){return (e&&e.closest&&(e.closest("button,[role=button],a")||e))||e;};' +
      'var all=[].slice.call(document.querySelectorAll("button,[role=button],a,[class*=send],[class*=submit]"));' +
      'for(var i=0;i<all.length&&out.length<10;i++){var e=up(all[i]);var r=e.getBoundingClientRect();' +
      'if(r.width<8||r.height<8)continue;' +
      'if(!(r.top<br.bottom+140&&r.bottom>br.top-60&&r.left>br.left+br.width*0.35))continue;' +   // 框那一行的右半段
      'push(e,"行");}' +
      'for(var i2=0;i2<all.length&&out.length<14;i2++){var e2=up(all[i2]);var r2=e2.getBoundingClientRect();' +
      'if(r2.width<8||r2.height<8)continue;' +
      'if(r2.left<br.left-60||r2.top<br.top-60||r2.left>br.right+400||r2.top>br.bottom+300)continue;' +
      'push(e2,"下");}' +
      'var pts=[[br.right-24,br.top+br.height/2],[br.right-24,br.bottom+16],[br.right-56,br.bottom+20]];' +
      'for(var p=0;p<pts.length;p++){try{var el=document.elementFromPoint(pts[p][0],pts[p][1]);if(el)push(up(el),"pt"+p);}catch(e){}}' +
      'return out;}catch(e){return[];}})(),' +
      'imgs:[].slice.call(document.querySelectorAll("img")).map(function(im){return im.currentSrc||im.src||"";}).filter(Boolean).slice(-20)};' +
      '})()';
}

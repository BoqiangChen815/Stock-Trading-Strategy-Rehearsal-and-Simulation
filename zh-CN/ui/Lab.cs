using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Text;
using System.Windows.Forms;
using Map=System.Collections.Generic.Dictionary<string,object>;

namespace Lab10 {
 sealed partial class Desk:Form {
  readonly Pipe pipe;
  readonly Panel root,head,bar,left,order,control,journal,settings;
  readonly List<Button> modes=new List<Button>(), periods=new List<Button>(), tabs=new List<Button>();
  readonly Button apply,demo,step,play,reset,load,edit,report,send,saveFeed,allow,resume,cancelRule,reconcile,cancelOrder,buy,sell,stop,low3,low5,trail,breakout,help;
  readonly Label brand,badge,caption,ticker,mark,time,stat,origin,hint,progress,msg,rule,latest,holdings,stopTitle,foot,values,feed,guide;
  readonly Picker speed,scenario,buffer,buyAfter;
  readonly TextBox symbol,qty,limit,price,percent,cross;
  readonly Chart chart;
  readonly ListBox list;
  readonly Timer timer=new Timer{Interval=160};
  readonly Stopwatch since=new Stopwatch();
  readonly List<string> ids=new List<string>();
  string csv="",custom="0,30.00\r\n2,30.01\r\n5,30.03\r\n10,30.10\r\n12,30.12\r\n30,29.90\r\n60,29.70\r\n65,29.66",lastList="";
  int tab=0,mode=2,initial=0,model=0;double funds=100000;
  bool running,building,review,dialog,disposed,dirty;
  long previous=0;Map view,options;
  static string[] code={"A","B","C"};static string[] models={"normal","rest","partial","lost","cancel-lost","late-fill"};
  public Desk(bool offline){
   review=offline;building=true;
   Text="TradingSys  ·  策略演练  /  Preview.10     仅本地虚拟成交，不连接券商交易";
   BackColor=K.Base;ForeColor=K.White;Font=K.F(13);StartPosition=FormStartPosition.CenterScreen;AutoScaleMode=AutoScaleMode.None;DoubleBuffered=true;AutoScroll=true;
   Icon=System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath);
   var area=Screen.FromPoint(Cursor.Position).WorkingArea;MinimumSize=new Size(Math.Min(940,area.Width),Math.Min(520,area.Height));Size=new Size(Math.Min(1330,area.Width),Math.Min(866,area.Height));
   pipe=new Pipe();root=K.P(this);root.BackColor=K.Base;head=K.P(root);head.BackColor=K.Base;
   brand=K.L(head,"策略演练",21,true);badge=K.L(head,"LAB  / 10",12,true);badge.ForeColor=K.Orange;badge.Font=K.F(14,true,true);
   foreach(string text in new[]{"A   实时行情","B   历史回放","C   场景实验"}){int n=modes.Count;modes.Add(K.B(head,text,()=>Choose(n)));}
   caption=K.L(head,"本地虚拟资金   /   无券商交易",13,true);caption.ForeColor=K.Mint;caption.TextAlign=ContentAlignment.MiddleRight;
   help=K.B(head,"使用说明",()=>Modal(HelpText));report=K.B(head,"导出报告",()=>Save(false));
   settings=K.P(root);symbol=K.T(settings,"SOXL");symbol.CharacterCasing=CharacterCasing.Upper;symbol.MaxLength=5;
   scenario=K.S(settings);apply=K.B(settings,"载入场景",()=>Setup(true));edit=K.B(settings,"自定义",()=>Modal(EditCustom));
   load=K.B(settings,"导入 CSV",()=>Modal(LoadHistory));saveFeed=K.B(settings,"保存采样",()=>Save(true));
   feed=K.L(settings,"",12);feed.ForeColor=K.Muted;
   demo=K.B(settings,"加载示范",()=>Do(new{op="demo"}),K.Orange);
   guide=K.L(settings,"",13);guide.ForeColor=K.Orange;
   bar=K.P(root);bar.BackColor=K.Base;
   play=K.B(bar,"播放",Play,K.Mint);step=K.B(bar,"单步",()=>{Stop();Do(new{op="step"});});speed=K.S(bar,"1×","5×","10×","30×");speed.SelectedIndex=1;
   reset=K.B(bar,"重置",()=>Setup(true));progress=K.L(bar,"",13);progress.ForeColor=K.Muted;
   send=K.B(bar,"手动送价",()=>{if(mode==1){Stop();Do(new{op="bar"});}else Modal(Inject);});
   hint=K.L(bar,"",12);hint.TextAlign=ContentAlignment.MiddleRight;hint.ForeColor=K.Blue;
   left=K.P(root);ticker=K.L(left,"",20,true);mark=K.L(left,"",31,true);mark.Font=K.F(31,true,true);mark.ForeColor=K.White;
   time=K.L(left,"",12);time.ForeColor=K.Muted;origin=K.L(left,"",12,true);origin.ForeColor=K.Orange;
   foreach(int m in new[]{1,3,5}){int min=m;periods.Add(K.B(left,m+"分",()=>Period(min)));}
   chart=new Chart();left.Controls.Add(chart);chart.Dragged=DragPrice;
   holdings=K.L(left,"",13,true);values=K.L(left,"",12);values.ForeColor=K.Muted;
   journal=K.P(root);rule=K.L(journal,"",13,true);rule.ForeColor=K.Orange;
   latest=K.L(journal,"",13);latest.ForeColor=K.White;
   foreach(string text in new[]{"策略日志","虚拟订单","成交明细"}){int n=tabs.Count;tabs.Add(K.B(journal,text,()=>{tab=n;RenderList();}));}
   reconcile=K.B(journal,"核对订单",()=>Act("reconcile"));cancelOrder=K.B(journal,"撤当前单",CancelOrder);
   list=new ListBox{BorderStyle=BorderStyle.None,IntegralHeight=false,HorizontalScrollbar=true,Font=K.F(13),BackColor=K.Card,ForeColor=K.Muted,ItemHeight=23};journal.Controls.Add(list);
   order=K.P(root);stat=K.L(order,"01    虚拟委托",15,true);stat.ForeColor=K.Orange;
   qty=Field(order,"股数",15,46,64,"1");limit=Field(order,"限价",158,46,125,"");
   buyAfter=K.S(order,"买后不设止损","买后固定止损","买后 3 分破低","买后 5 分破低");
   buy=K.B(order,"虚拟买入",()=>Trade("buy"),K.Mint);sell=K.B(order,"全部卖出",()=>Trade("sell-all"),K.Red);
   foot=K.L(order,"",12);foot.ForeColor=K.Muted;
   control=K.P(root);stopTitle=K.L(control,"02    止损与突破",15,true);stopTitle.ForeColor=K.Orange;
   price=Field(control,"固定价",15,47,92,"29.80");stop=K.B(control,"设置价格止损",()=>Guard(()=>SetStop(K.Parse(price.Text,"止损价"))));
   buffer=K.S(control,"贴着低点","ATR 缓冲");low3=K.B(control,"3 分破低",()=>Lower(3));low5=K.B(control,"5 分破低",()=>Lower(5));
   percent=Field(control,"回撤 %",15,127,92,"1.5");trail=K.B(control,"设置回撤",()=>Guard(()=>Act("set-stop",new Map{{"trailingPercent",K.Parse(percent.Text,"回撤")}})));
   cross=Field(control,"上穿价",15,167,92,"30.10");breakout=K.B(control,"设置突破买入",()=>Trade("set-breakout"));
   msg=K.L(control,"",12);msg.ForeColor=K.Muted;msg.TextAlign=ContentAlignment.TopLeft;
   cancelRule=K.B(control,"取消规则",()=>{if(Confirm("取消本轮全部止损 / 突破组件？不会撤销虚拟挂单。"))Act("cancel-stop");});
   allow=K.B(control,"暂停策略",()=>Act(K.Is(view,"enabled")?"disable":"enable"));resume=K.B(control,"恢复规则",()=>Act("resume-stop"));
   Period(1);building=false;
   Resize+=(s,e)=>LayoutAll();LayoutAll();
   scenario.SelectedIndexChanged+=(s,e)=>{if(!building)Pending();};symbol.TextChanged+=(s,e)=>{if(!building)Pending();};
   timer.Tick+=(s,e)=>OnClock();Setup(false);if(!offline){Shown+=(s,e)=>{LayoutAll();timer.Start();};}
  }
  TextBox Field(Control p,string name,int x,int y,int width,string val){var l=K.L(p,name,13);l.ForeColor=K.Muted;K.At(l,x,y,60,26);var t=K.T(p,val);K.At(t,x+58,y,width,27);return t;}
  void LayoutAll(){
   if(building||root==null)return;
   int w=Math.Max(976,ClientSize.Width-(ClientSize.Height<718?19:0)),h=Math.Max(718,ClientSize.Height);
   root.Size=new Size(w,h);int x=12,R=Math.Max(372,Math.Min(458,(int)(w*.37))),L=w-R-34;
   K.At(head,12,1,w-24,56);K.At(brand,0,3,97,49);K.At(badge,99,6,74,42);
   for(int i=0;i<3;i++)K.At(modes[i],181+i*119,10,113,35);
   K.At(caption,537,8,w-754,36);K.At(report,w-205,11,87,33);K.At(help,w-111,11,87,33);
   K.At(settings,x,57,w-24,84);K.At(symbol,13,14,80);K.At(scenario,104,14,245);K.At(apply,360,11,103,32);K.At(edit,474,11,88,32);K.At(demo,572,11,104,32);
   K.At(feed,mode==2?689:104,11,mode==2?w-724:246,32);K.At(guide,13,48,w-50,29);K.At(load,474,11,102,32);K.At(saveFeed,474,11,104,32);
   K.At(bar,x,143,w-24,48);K.At(play,0,6,94,33);K.At(step,103,6,68,33);K.At(speed,180,10,68);K.At(reset,257,6,74,33);K.At(progress,347,6,171,33);K.At(send,514,6,98,33);K.At(hint,619,1,w-645,44);
   int top=192,H=h-top-12,lh=Math.Max(272,(int)(H*.563));
   K.At(left,12,top,L,lh);K.At(ticker,14,9,87,35);K.At(mark,102,4,158,43);K.At(origin,14,43,L-30,23);K.At(time,247,6,Math.Max(111,L-432),35);
   for(int i=0;i<3;i++)K.At(periods[i],L-169+i*52,11,46,29);
   K.At(chart,7,68,L-14,lh-126);K.At(holdings,14,lh-57,L-26,26);K.At(values,14,lh-29,L-26,23);
   K.At(journal,12,top+lh+10,L,H-lh-10);K.At(rule,14,4,L-27,29);K.At(latest,14,32,L-27,25);
   for(int i=0;i<3;i++)K.At(tabs[i],13+i*88,66,82,28);
   K.At(reconcile,L-198,66,90,28);K.At(cancelOrder,L-100,66,88,28);K.At(list,14,106,L-28,journal.Height-115);
   int X=22+L;K.At(order,X,top,R,190);K.At(stat,15,6,150,31);K.At(buyAfter,R-176,8,160,29);
   K.At(limit,216,46,R-232);K.At(buy,15,85,(R-40)/2,49);K.At(sell,(R-40)/2+25,85,(R-40)/2,49);K.At(foot,15,139,R-30,46);
   K.At(control,X,top+200,R,H-200);K.At(stopTitle,15,5,184,33);K.At(stop,175,44,R-190,32);
   int m=(R-40)/3;K.At(buffer,15,87,m+4,31);K.At(low3,m+27,84,m-4,32);K.At(low5,2*m+30,84,m-6,32);
   K.At(trail,175,124,R-190,32);K.At(breakout,175,164,R-190,32);
   K.At(msg,15,206,R-30,control.Height-259);K.At(allow,15,control.Height-46,m-2,33);K.At(resume,m+21,control.Height-46,m-2,33);K.At(cancelRule,2*m+27,control.Height-46,R-2*m-42,33);
  }
  void Stop(){running=false;play.Text=mode==0?"断开采样":"播放";}
  void Play(){if(mode==0){if(Confirm("断开本次只读行情采样？虚拟成交与报告仍可查看。"))Do(new{op="disconnect"});return;}if(running){Stop();return;}since.Restart();running=true;play.Text="暂停播放";}
  void OnClock(){if(dialog||chart.Dragging||view==null||disposed)return;
   if(K.Str(view,"mode")=="A"){if(Environment.TickCount-previous>850||Environment.TickCount<previous){previous=Environment.TickCount;Do(new{op="view"});}return;}
   if(!running)return;int ms=(int)Math.Min(1000,since.ElapsedMilliseconds);since.Restart();Do(new{op="play",ms=ms,speed=new[]{1,5,10,30}[speed.SelectedIndex]});
  }
  new void Modal(Action a){if(dialog)return;dialog=true;Stop();try{a();}catch(Exception ex){K.Info(this,ex.Message);}finally{dialog=false;}}
  bool Confirm(string msg0){bool ok=false;Modal(()=>ok=K.Ask(this,msg0));return ok;}
  void Guard(Action a){try{a();}catch(Exception ex){Modal(()=>K.Info(this,ex.Message));}}
  Map Do(object req){
   try{
    Map outp=pipe.Send(req);if(K.Is(outp,"ok")&&outp.ContainsKey("lessons")&&ids.Count==0){building=true;foreach(object[] row in K.Arr(outp,"lessons")){ids.Add((string)row[0]);scenario.Items.Add((string)row[1]);}scenario.SelectedIndex=0;building=false;}
    if(outp.ContainsKey("view")&&outp["view"]!=null){view=(Map)outp["view"];Render();}
    if(!K.Is(outp,"ok"))throw new Exception(K.Str(outp,"error"));return outp;
   }catch(Exception ex){Stop();if(review||dialog)throw;Modal(()=>K.Info(this,ex.GetBaseException().Message));return null;}
  }
  void Choose(int m){
   if(mode==m&&!dirty)return;
   if(view!=null&&K.Str(view,"mode")=="A"&&!K.Is(view,"ended")&&m!=0){if(!Confirm("切换模式会断开本轮行情。需要保留采样请先取消并点「保存采样」。"))return;Do(new{op="disconnect"});}
   mode=m;Pending();
  }
  void Pending(){Stop();dirty=true;Render();}
  void Period(int n){chart.Period=n;for(int i=0;i<3;i++)K.Select(periods[i],new[]{1,3,5}[i]==n);chart.Invalidate();}
  void Setup(bool ask){
   Stop();if(review&&mode==0)throw new Exception("offline only");
   var o=new Map{{"mode",code[mode]},{"symbol",mode==1&&csv.Length==0?"SOXL":symbol.Text.Trim().ToUpperInvariant()},{"cash",funds}};
   string id=ids.Count==0?"chase":ids[scenario.SelectedIndex];
   if(mode==2){o["id"]=id;if(id=="custom"){o["text"]=custom;o["shares"]=initial;o["model"]=models[model];}}
   if(mode==1)o["text"]=csv;
   if(ask){string warning="开始新一轮将清空本地虚拟委托、持仓和记录。需要保存请先导出。";
    if(mode==0)warning+="\n\n允许本次只读采样 US."+o["symbol"]+"？\n使用本机 OpenD 的逐笔、分钟线和时段状态，可能占用行情订阅额度。不读取账户，不发送交易。\n只在本窗口内按新鲜逐笔演练，不代表券商成交。";
    if(!Confirm(warning))return;}
   if(Do(new{op="setup",options=o,consent=mode==0?"QUOTES_ONLY":"OFFLINE"})==null){if(view==null)throw new Exception("本地引擎未能初始化，请确认使用完整的独立演练目录。");return;}
   building=true;options=o;symbol.Text=K.Str(view,"symbol");building=false;dirty=false;
   tab=0;qty.Text="1";limit.Clear();price.Text=mode==2&&id!="custom"?"29.80":"";cross.Text=mode==2&&id!="custom"?"30.10":"";percent.Text="1.5";buffer.SelectedIndex=0;buyAfter.SelectedIndex=0;
   Render();
  }
  void Act(string name,Map body=null){body=body??new Map();body["action"]=name;Do(new{op="act",body=body});}
  void CancelOrder(){string id=K.Str(view,"canCancel");if(id!=""&&Confirm("只撤演练簿的这一笔：\n"+view["latest"]+"\n并终止本次追价。"))Act("cancel-order",new Map{{"clientId",id}});}
  void Lower(int n){Act("set-stop",new Map{{"lowerMinutes",n},{"buffer",buffer.SelectedIndex==1?"atr":"none"}});}
  void SetStop(double v){Act("set-stop",new Map{{"price",v}});}
  void DragPrice(double v){if(dirty||v<=0||v>=K.D(view["price"]))return;if(Confirm("确认将虚拟全仓价格止损设为 "+K.Price(v)+"？\n保留已有破低和回撤条件。")){price.Text=K.Price(v);SetStop(v);}}
  void Trade(string key){Guard(()=>{
   var b=new Map();bool sellSide=key=="sell-all";
   if(limit.Text.Trim()!="")b["limit"]=K.Parse(limit.Text,"委托限价");else if(!sellSide)b["chase"]=true;
   if(!sellSide){b["quantity"]=K.Count(qty.Text);
    if(key=="set-breakout")b["threshold"]=K.Parse(cross.Text,"上穿价");
    if(buyAfter.SelectedIndex==1)b["stopAfter"]=new Map{{"price",K.Parse(price.Text,"买后固定止损价")}};
    if(buyAfter.SelectedIndex>=2)b["stopAfter"]=new Map{{"lowerMinutes",buyAfter.SelectedIndex==2?3:5},{"buffer",buffer.SelectedIndex==1?"atr":"none"}};
   }
   Act(key,b);
  });}
  void RenderList(){
   for(int i=0;i<tabs.Count;i++)K.Select(tabs[i],tab==i);
   var data=K.Arr(view,new[]{"logs","records","trades"}[tab]);var key=tab+":"+String.Join("\n",data);
   if(lastList==key)return;lastList=key;list.BeginUpdate();list.Items.Clear();if(data.Length==0)list.Items.Add(tab==1?"暂无虚拟订单":"暂无成交；符合价格的下一笔样本才可能成交");else list.Items.AddRange(data);list.EndUpdate();
  }
  void Render(){
   if(view==null)return;var v=view;bool a=mode==0,b=mode==1,c=mode==2;bool live=K.Str(v,"mode")=="A",finished=K.Is(v,"finish"),ended=K.Is(v,"ended");
   for(int j=0;j<3;j++)K.Select(modes[j],mode==j);
   scenario.Visible=c;edit.Visible=c;demo.Visible=c;load.Visible=b;saveFeed.Visible=a;
   feed.SetBounds(c?689:104,11,c?root.Width-724:246,32);feed.Text=c?"示范只加载，不自动播放":b?(csv.Length==0?"内置 · SOXL 真实成交采样":"已选 CSV · 载入后回放"):"OpenD 只读 · 每约 7 秒采样";
   apply.Text=a?"连接行情":b?"载入回放":"载入场景";apply.BackColor=dirty?K.Orange:K.Layer;apply.ForeColor=dirty?K.Base:K.White;
   demo.Enabled=!dirty&&K.Is(v,"demo");saveFeed.Enabled=live&&K.D(v["samples"])>=2;
   symbol.Enabled=!b||csv.Length>0;
   guide.Text=dirty?"待载入 · 下方仍为上一轮。请点「"+apply.Text+"」应用新的模式、代码或场景。":K.Str(v,"hint");
   if(finished||ended)Stop();step.Enabled=!dirty&&!a&&!finished;play.Enabled=a?live&&!ended:!dirty&&!finished;reset.Enabled=!dirty;speed.Enabled=!a;
   send.Visible=!dirty&&(b||(c&&K.Is(v,"custom")));send.Text=b?"按分钟走":"手动送价";send.Enabled=!b||!finished;if(!running)play.Text=a?"断开采样":"播放";
   progress.Text=live?"逐笔采样  "+v["samples"]+" 条":("样本  "+(K.D(v["index"])+1)+" / "+v["count"]+"    "+v["time"]);
   hint.Text=K.Is(v,"blocked")?"回执未知 · 禁止重发，核对或重置本轮。":K.Str(v,"tip")!=""?K.Str(v,"tip"):"播放控制时间；策略暂停不撤挂单。";
   hint.ForeColor=K.Is(v,"blocked")?K.Red:K.Blue;
   ticker.Text=K.Str(v,"symbol");mark.Text=K.Price(v["price"]);time.Text=live?"成交  "+v["trade"]:"美东  "+v["time"];
   origin.Text=(live?"A  /  "+v["stage"]+" · OpenD 采样":K.Str(v,"mode")=="B"?"B  /  "+v["name"]:"C  /  合成行情  ·  "+v["name"])+"   /   "+v["model"];
   holdings.Text="虚拟现金  $"+K.Money(v["cash"])+"      持仓  "+v["quantity"]+" 股      成本  "+K.Price(v["cost"]);
   values.Text="浮动盈亏  "+K.Money(v["pnl"])+"      已实现  "+K.Money(v["realized"])+"      "+(K.D(v["quantity"])>0?"↕ 拖右侧价签  ·  淡红仅参考":"仅虚拟撮合  ·  无手续费");
   chart.View=v;chart.Enabled=!dirty;chart.Invalidate();rule.Text=K.Str(v,"status");latest.Text=K.Str(v,"latest");RenderList();
   bool sel=!dirty&&K.Is(v,"ready"),enabled=K.Is(v,"enabled"),lockout=K.Is(v,"blocked"),held=K.D(v["quantity"])>0;
   bool go=sel&&enabled&&!lockout&&K.Is(v,"usable")&&(!finished||K.Is(v,"custom"));bool free=!K.Is(v,"pending");
   buy.Enabled=breakout.Enabled=go&&free;sell.Enabled=go&&held&&free;stop.Enabled=low3.Enabled=low5.Enabled=trail.Enabled=go&&free&&held;
   allow.Enabled=sel&&(!lockout||enabled);allow.Text=enabled?"暂停策略":"允许策略";resume.Enabled=go&&free&&(K.Str(v,"rule")=="PAUSED"||K.Str(v,"rule")=="NEEDS_REVIEW");
   cancelRule.Enabled=sel&&enabled&&K.Str(v,"rule")!=""&&!lockout;reconcile.Enabled=sel;cancelOrder.Enabled=sel&&enabled&&K.Str(v,"canCancel")!="";
   foot.Text=K.Is(v,"barsOnly")?"分钟线只按收盘近似。买入需填限价，不能验证逐笔追价。":"限价留空：买入用方案 C，全卖按下笔市价。\n首单 +0.3% · 硬顶 +1% · 最多重挂 10 次 / 150 秒";
   msg.Text=(enabled?"策略已允许  ·  ":"策略已暂停  ·  ")+(K.Str(v,"detail")!=""?K.Str(v,"detail"):"止损可叠加，先触发者全平。突破沿用上方股数和限价。\n只在本演练窗口生效。 ");
  }
  void Save(bool samples){Modal(()=>{var ret=Do(new{op="export",kind=samples?"csv":"report"});if(ret!=null)K.Save(this,K.Str(ret,"content"),samples);});}
  void LoadHistory(){
   if(csv.Length!=0&&MessageBox.Show(this,"恢复内置 SOXL 历史样本？选「否」可选择另一份 CSV。","历史来源",MessageBoxButtons.YesNo)==DialogResult.Yes){csv="";Pending();return;}
   using(var d=new OpenFileDialog{Title="选择单标的行情 CSV  ·  time,price 或 time,symbol,price 或 1 分钟 OHLC",Filter="历史行情 (*.csv)|*.csv"}){
    if(d.ShowDialog(this)!=DialogResult.OK)return;
    if(new FileInfo(d.FileName).Length>900000)throw new Exception("CSV 不应超过 900 KB");
    var text=File.ReadAllText(d.FileName,Encoding.UTF8);if(String.IsNullOrWhiteSpace(text))throw new Exception("导入文件为空");csv=text;Pending();
   }
  }
  Form Box(string title,int w,int h){return new Form{Text=title,FormBorderStyle=FormBorderStyle.FixedDialog,AutoScaleMode=AutoScaleMode.None,BackColor=K.Card,ClientSize=new Size(w,h),StartPosition=FormStartPosition.CenterParent,MaximizeBox=false,MinimizeBox=false,Font=K.F(13)};}
  void EditCustom(){using(var d=Box("C   /   自定义样本与成交模型",555,429)){
   K.At(K.L(d,"每行：累计秒数,价格   ·   从 0 开始   ·   - 表示无行情",14,true),18,12,520);
   var path=K.T(d,custom);path.Multiline=true;path.TextAlign=HorizontalAlignment.Left;path.ScrollBars=ScrollBars.Vertical;path.MaxLength=240000;path.AcceptsReturn=true;K.At(path,18,55,258,307);
   TextBox initialShares=Field(d,"初始股",292,65,164,initial.ToString()),budget=Field(d,"总资金",292,107,164,funds.ToString(CultureInfo.InvariantCulture));
   var s=K.S(d,"下一笔撮合","强制挂单不成交","部分成交一次","丢失下单回执","丢失撤单回执","撤单时回报成交");s.SelectedIndex=model;K.At(s,292,154,223);
   K.At(K.L(d,"初始股按首个价格计入成本。\n会自动生成之前 60 根合成 K 线。\n\n载入后可以按路径播放，或手动送价接管后续路径。",13),292,192,231,154);
   var ok=K.B(d,"保存并返回",()=>{d.DialogResult=DialogResult.OK;},K.Orange);K.At(ok,361,375,155,36);
   if(d.ShowDialog(this)!=DialogResult.OK)return;
   int n=initialShares.Text.Trim()=="0"?0:K.Count(initialShares.Text);double f=K.Parse(budget.Text,"资金");
   initial=n;funds=f;model=s.SelectedIndex;custom=path.Text;scenario.SelectedIndex=ids.IndexOf("custom");Pending();
  }}
  void Inject(){using(var d=Box("送入下一笔虚拟成交",366,193)){
   var px=Field(d,"价格",22,22,226,K.Price(view["price"]));var sec=Field(d,"间隔秒",22,65,226,"5");
   K.At(K.L(d,"将替换剩余路径，重置可恢复。",12),22,99,332,27);
   K.At(K.B(d,"确认送价",()=>{d.DialogResult=DialogResult.OK;},K.Orange),181,137,125,36);
   if(d.ShowDialog(this)==DialogResult.OK)Do(new{op="inject",price=K.Parse(px.Text,"送价"),seconds=K.Count(sec.Text)});
  }}
  void HelpText(){string p=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"README.md");using(var d=Box("Preview.10   /   演练手册",Math.Min(820,Screen.FromControl(this).WorkingArea.Width-65),Math.Min(615,Screen.FromControl(this).WorkingArea.Height-65))){var t=K.T(d,"");t.Multiline=true;t.ReadOnly=true;t.MaxLength=200000;t.TextAlign=HorizontalAlignment.Left;t.BackColor=K.Card;t.BorderStyle=BorderStyle.None;t.ScrollBars=ScrollBars.Vertical;t.Text=File.ReadAllText(p).Replace("\r","").Replace("\n","\r\n");t.Select(0,0);d.Padding=new Padding(17);t.Dock=DockStyle.Fill;d.ShowDialog(this);}}
  protected override void OnFormClosing(FormClosingEventArgs e){Stop();timer.Stop();base.OnFormClosing(e);}
  protected override void Dispose(bool disposing){if(disposing&&!disposed){disposed=true;timer.Dispose();if(pipe!=null)pipe.Dispose();}base.Dispose(disposing);}
 }
}

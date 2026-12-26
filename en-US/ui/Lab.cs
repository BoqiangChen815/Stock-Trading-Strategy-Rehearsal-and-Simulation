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
   Text="TradingSys Strategy Lab  /  Preview.10 EN     Local simulation only  ·  No live orders";
   BackColor=K.Base;ForeColor=K.White;Font=K.F(13);StartPosition=FormStartPosition.CenterScreen;AutoScaleMode=AutoScaleMode.None;DoubleBuffered=true;AutoScroll=true;
   Icon=System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath);
   var area=Screen.FromPoint(Cursor.Position).WorkingArea;MinimumSize=new Size(Math.Min(940,area.Width),Math.Min(520,area.Height));Size=new Size(Math.Min(1330,area.Width),Math.Min(866,area.Height));
   pipe=new Pipe();root=K.P(this);root.BackColor=K.Base;head=K.P(root);head.BackColor=K.Base;
   brand=K.L(head,"Strategy Lab",21,true);badge=K.L(head,"PREVIEW 10",12,true);badge.ForeColor=K.Orange;badge.Font=K.F(13,true,true);
   foreach(string text in new[]{"A   Live quotes","B   Replay","C   Scenarios"}){int n=modes.Count;modes.Add(K.B(head,text,()=>Choose(n)));}
   caption=K.L(head,"Simulated funds  /  No live orders",13,true);caption.ForeColor=K.Mint;caption.TextAlign=ContentAlignment.MiddleRight;
   help=K.B(head,"Help",()=>Modal(HelpText));report=K.B(head,"Export report",()=>Save(false));
   settings=K.P(root);symbol=K.T(settings,"SOXL");symbol.CharacterCasing=CharacterCasing.Upper;symbol.MaxLength=5;
   scenario=K.S(settings);apply=K.B(settings,"Load scenario",()=>Setup(true));edit=K.B(settings,"Custom",()=>Modal(EditCustom));
   load=K.B(settings,"Import CSV",()=>Modal(LoadHistory));saveFeed=K.B(settings,"Save ticks",()=>Save(true));
   feed=K.L(settings,"",12);feed.ForeColor=K.Muted;
   demo=K.B(settings,"Load demo",()=>Do(new{op="demo"}),K.Orange);
   guide=K.L(settings,"",13);guide.ForeColor=K.Orange;
   bar=K.P(root);bar.BackColor=K.Base;
   play=K.B(bar,"Play",Play,K.Mint);step=K.B(bar,"Step",()=>{Stop();Do(new{op="step"});});speed=K.S(bar,"1×","5×","10×","30×");speed.SelectedIndex=1;
   reset=K.B(bar,"Reset",()=>Setup(true));progress=K.L(bar,"",13);progress.ForeColor=K.Muted;
   send=K.B(bar,"Send price",()=>{if(mode==1){Stop();Do(new{op="bar"});}else Modal(Inject);});
   hint=K.L(bar,"",12);hint.TextAlign=ContentAlignment.MiddleRight;hint.ForeColor=K.Blue;
   left=K.P(root);ticker=K.L(left,"",20,true);mark=K.L(left,"",31,true);mark.Font=K.F(31,true,true);mark.ForeColor=K.White;
   time=K.L(left,"",12);time.ForeColor=K.Muted;origin=K.L(left,"",12,true);origin.ForeColor=K.Orange;
   foreach(int m in new[]{1,3,5}){int min=m;periods.Add(K.B(left,m+"m",()=>Period(min)));}
   chart=new Chart();left.Controls.Add(chart);chart.Dragged=DragPrice;
   holdings=K.L(left,"",13,true);values=K.L(left,"",12);values.ForeColor=K.Muted;
   journal=K.P(root);rule=K.L(journal,"",13,true);rule.ForeColor=K.Orange;
   latest=K.L(journal,"",13);latest.ForeColor=K.White;
   foreach(string text in new[]{"Strategy log","Simulated orders","Fills"}){int n=tabs.Count;tabs.Add(K.B(journal,text,()=>{tab=n;RenderList();}));}
   reconcile=K.B(journal,"Reconcile",()=>Act("reconcile"));cancelOrder=K.B(journal,"Cancel order",CancelOrder);
   list=new ListBox{BorderStyle=BorderStyle.None,IntegralHeight=false,HorizontalScrollbar=true,Font=K.F(13),BackColor=K.Card,ForeColor=K.Muted,ItemHeight=23};journal.Controls.Add(list);
   order=K.P(root);stat=K.L(order,"01    Order ticket",15,true);stat.ForeColor=K.Orange;
   qty=Field(order,"Shares",15,46,64,"1");limit=Field(order,"Limit",158,46,125,"");
   buyAfter=K.S(order,"After buy · No stop","After buy · Price stop","After buy · 3m lower low","After buy · 5m lower low");
   buy=K.B(order,"Buy",()=>Trade("buy"),K.Mint);sell=K.B(order,"Sell all",()=>Trade("sell-all"),K.Red);
   foot=K.L(order,"",12);foot.ForeColor=K.Muted;
   control=K.P(root);stopTitle=K.L(control,"02    Stops and breakouts",15,true);stopTitle.ForeColor=K.Orange;
   price=Field(control,"Stop",15,47,92,"29.80");stop=K.B(control,"Set price stop",()=>Guard(()=>SetStop(K.Parse(price.Text,"Stop price"))));
   buffer=K.S(control,"At low","ATR buffer");low3=K.B(control,"3m lower low",()=>Lower(3));low5=K.B(control,"5m lower low",()=>Lower(5));
   percent=Field(control,"Trail %",15,127,92,"1.5");trail=K.B(control,"Set trailing stop",()=>Guard(()=>Act("set-stop",new Map{{"trailingPercent",K.Parse(percent.Text,"Trailing percentage")}})));
   cross=Field(control,"Trigger",15,167,92,"30.10");breakout=K.B(control,"Set breakout buy",()=>Trade("set-breakout"));
   msg=K.L(control,"",12);msg.ForeColor=K.Muted;msg.TextAlign=ContentAlignment.TopLeft;
   cancelRule=K.B(control,"Clear rules",()=>{if(Confirm("Clear all stops and breakout rules for this run?\nOpen simulated orders will stay active."))Act("cancel-stop");});
   allow=K.B(control,"Pause strategy",()=>Act(K.Is(view,"enabled")?"disable":"enable"));resume=K.B(control,"Resume rule",()=>Act("resume-stop"));
   Period(1);building=false;
   Resize+=(s,e)=>LayoutAll();LayoutAll();
   scenario.SelectedIndexChanged+=(s,e)=>{if(!building)Pending();};symbol.TextChanged+=(s,e)=>{if(!building)Pending();};
   timer.Tick+=(s,e)=>OnClock();Setup(false);if(!offline){Shown+=(s,e)=>{LayoutAll();timer.Start();};}
  }
  TextBox Field(Control p,string name,int x,int y,int width,string val,int labelWidth=58){var l=K.L(p,name,13);l.ForeColor=K.Muted;K.At(l,x,y,labelWidth,26);var t=K.T(p,val);K.At(t,x+labelWidth,y,width,27);return t;}
  void LayoutAll(){
   if(building||root==null)return;
   int w=Math.Max(976,ClientSize.Width-(ClientSize.Height<718?19:0)),h=Math.Max(718,ClientSize.Height);
   root.Size=new Size(w,h);int x=12,R=Math.Max(372,Math.Min(458,(int)(w*.37))),L=w-R-34;
   K.At(head,12,1,w-24,56);K.At(brand,0,2,136,49);K.At(badge,139,7,80,42);
   K.At(modes[0],231,10,121,35);K.At(modes[1],359,10,98,35);K.At(modes[2],464,10,119,35);
   caption.Text=w<1050?"Simulation only":"Simulated funds  /  No live orders";
   K.At(caption,590,8,w-812,36);K.At(report,w-205,11,112,33);K.At(help,w-86,11,62,33);
   K.At(settings,x,57,w-24,84);K.At(symbol,13,14,80);K.At(scenario,104,11,245,32);K.At(apply,359,11,119,32);K.At(edit,488,11,84,32);K.At(demo,582,11,102,32);
   K.At(feed,mode==2?698:104,11,mode==2?w-733:245,32);K.At(guide,13,46,w-50,33);K.At(load,488,11,102,32);K.At(saveFeed,488,11,104,32);
   K.At(bar,x,143,w-24,48);K.At(play,0,6,99,33);K.At(step,107,6,64,33);K.At(speed,179,6,68,33);K.At(reset,255,6,70,33);K.At(progress,340,6,193,33);K.At(send,538,6,105,33);K.At(hint,653,1,w-679,44);
   int top=192,H=h-top-12,lh=Math.Max(272,(int)(H*.563));
   K.At(left,12,top,L,lh);K.At(ticker,14,9,87,35);K.At(mark,102,4,171,43);K.At(origin,14,43,L-30,23);K.At(time,275,7,L-450,35);
   for(int i=0;i<3;i++)K.At(periods[i],L-169+i*52,11,46,29);
   K.At(chart,7,68,L-14,lh-126);K.At(holdings,14,lh-57,L-26,26);K.At(values,14,lh-29,L-26,23);
   K.At(journal,12,top+lh+10,L,H-lh-10);K.At(rule,14,3,L-27,37);K.At(latest,14,40,L-27,22);
   K.At(tabs[0],13,69,104,30);K.At(tabs[1],123,69,137,30);K.At(tabs[2],266,69,60,30);
   K.At(reconcile,L-220,69,91,30);K.At(cancelOrder,L-123,69,109,30);K.At(list,14,110,L-28,journal.Height-118);
   int X=22+L;K.At(order,X,top,R,190);K.At(stat,15,6,143,31);K.At(buyAfter,R-210,8,194,29);
   K.At(limit,216,46,R-232);K.At(buy,15,85,(R-40)/2,49);K.At(sell,(R-40)/2+25,85,(R-40)/2,49);K.At(foot,15,139,R-30,46);
   K.At(control,X,top+200,R,H-200);K.At(stopTitle,15,5,R-30,33);K.At(stop,175,44,R-190,32);
   int m=(R-40)/3;K.At(buffer,15,87,m+4,31);K.At(low3,m+27,84,m-4,32);K.At(low5,2*m+30,84,m-6,32);
   K.At(trail,175,124,R-190,32);K.At(breakout,175,164,R-190,32);
   K.At(msg,15,204,R-30,control.Height-256);K.At(allow,15,control.Height-46,m+12,33);K.At(resume,m+33,control.Height-46,m,33);K.At(cancelRule,2*m+39,control.Height-46,R-2*m-54,33);
  }
  void Stop(){running=false;play.Text=mode==0?"Disconnect":"Play";}
  void Play(){if(mode==0){if(Confirm("Disconnect the read-only quote feed?\nYou can still review simulated fills and export a report."))Do(new{op="disconnect"});return;}if(running){Stop();return;}since.Restart();running=true;play.Text="Pause";}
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
   if(view!=null&&K.Str(view,"mode")=="A"&&!K.Is(view,"ended")&&m!=0){if(!Confirm("Switching modes will disconnect the quote feed.\nTo keep your samples, select Cancel and then Save ticks."))return;Do(new{op="disconnect"});}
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
   if(ask){string warning="Starting a new run clears your simulated orders, positions and log.\nExport a report first if you want to keep a copy.";
    if(mode==0)warning+="\n\nAllow read-only quotes for US."+o["symbol"]+"?\nThe local OpenD service will read trades, minute bars and session status. This may use your quote subscription quota.\nStrategy Lab reads no account data and sends no orders to a broker. Only fresh trades can produce simulated fills in this window.";
    if(!Confirm(warning))return;}
   if(Do(new{op="setup",options=o,consent=mode==0?"QUOTES_ONLY":"OFFLINE"})==null){if(view==null)throw new Exception("The simulation engine could not start. Check that you have the complete Strategy Lab folder.");return;}
   building=true;options=o;symbol.Text=K.Str(view,"symbol");building=false;dirty=false;
   tab=0;qty.Text="1";limit.Clear();price.Text=mode==2&&id!="custom"?"29.80":"";cross.Text=mode==2&&id!="custom"?"30.10":"";percent.Text="1.5";buffer.SelectedIndex=0;buyAfter.SelectedIndex=0;
   Render();
  }
  void Act(string name,Map body=null){body=body??new Map();body["action"]=name;Do(new{op="act",body=body});}
  void CancelOrder(){string id=K.Str(view,"canCancel");if(id!=""&&Confirm("Cancel this simulated order and stop chasing the price?\n\n"+view["latest"]+"\nAll other orders will stay active."))Act("cancel-order",new Map{{"clientId",id}});}
  void Lower(int n){Act("set-stop",new Map{{"lowerMinutes",n},{"buffer",buffer.SelectedIndex==1?"atr":"none"}});}
  void SetStop(double v){Act("set-stop",new Map{{"price",v}});}
  void DragPrice(double v){if(dirty||v<=0||v>=K.D(view["price"]))return;if(Confirm("Set a price stop for the entire simulated position at $"+K.Price(v)+"?\nAny lower low and trailing stops will stay active.")){price.Text=K.Price(v);SetStop(v);}}
  void Trade(string key){Guard(()=>{
   var b=new Map();bool sellSide=key=="sell-all";
   if(limit.Text.Trim()!="")b["limit"]=K.Parse(limit.Text,"Limit price");else if(!sellSide)b["chase"]=true;
   if(!sellSide){b["quantity"]=K.Count(qty.Text);
    if(key=="set-breakout")b["threshold"]=K.Parse(cross.Text,"Trigger");
    if(buyAfter.SelectedIndex==1)b["stopAfter"]=new Map{{"price",K.Parse(price.Text,"Stop price after buying")}};
    if(buyAfter.SelectedIndex>=2)b["stopAfter"]=new Map{{"lowerMinutes",buyAfter.SelectedIndex==2?3:5},{"buffer",buffer.SelectedIndex==1?"atr":"none"}};
   }
   Act(key,b);
  });}
  void RenderList(){
   for(int i=0;i<tabs.Count;i++)K.Select(tabs[i],tab==i);
   var data=K.Arr(view,new[]{"logs","records","trades"}[tab]);var key=tab+":"+String.Join("\n",data);
   if(lastList==key)return;lastList=key;list.BeginUpdate();list.Items.Clear();if(data.Length==0)list.Items.Add(tab==1?"No simulated orders yet.":"No fills yet. An order can fill on the next eligible tick.");else list.Items.AddRange(data);list.EndUpdate();
  }
  void Render(){
   if(view==null)return;var v=view;bool a=mode==0,b=mode==1,c=mode==2;bool live=K.Str(v,"mode")=="A",finished=K.Is(v,"finish"),ended=K.Is(v,"ended");
   for(int j=0;j<3;j++)K.Select(modes[j],mode==j);
   scenario.Visible=c;edit.Visible=c;demo.Visible=c;load.Visible=b;saveFeed.Visible=a;
   feed.SetBounds(c?698:104,11,c?root.Width-733:245,32);feed.Text=c?"Demos start paused. Select Play to begin.":b?(csv.Length==0?"Built-in sample  ·  SOXL trades":"CSV selected  ·  Load to replay"):"Read-only OpenD  ·  About every 7 sec";
   apply.Text=a?"Connect":b?"Load replay":"Load scenario";apply.BackColor=dirty?K.Orange:K.Layer;apply.ForeColor=dirty?K.Base:K.White;
   demo.Enabled=!dirty&&K.Is(v,"demo");saveFeed.Enabled=live&&K.D(v["samples"])>=2;
   symbol.Enabled=!b||csv.Length>0;
   guide.Text=dirty?"Previous run shown below. Select "+apply.Text+" to apply the new mode, symbol or scenario.":K.Str(v,"hint");
   if(finished||ended)Stop();step.Enabled=!dirty&&!a&&!finished;play.Enabled=a?live&&!ended:!dirty&&!finished;reset.Enabled=!dirty;speed.Enabled=!a;
   send.Visible=!dirty&&(b||(c&&K.Is(v,"custom")));send.Text=b?"Next minute":"Send price";send.Enabled=!b||!finished;if(!running)play.Text=a?"Disconnect":"Play";
   progress.Text=live?"Ticks collected   "+v["samples"]:((K.Is(v,"barsOnly")?"Bar  ":"Tick  ")+(K.D(v["index"])+1)+" / "+v["count"]+"    "+v["time"]);
   hint.Text=K.Is(v,"blocked")?"Order status unknown. Do not resubmit. Reconcile or reset the run.":K.Str(v,"tip")!=""?K.Str(v,"tip"):"Pausing the strategy leaves open orders active.";
   hint.ForeColor=K.Is(v,"blocked")?K.Red:K.Blue;
   ticker.Text=K.Str(v,"symbol");mark.Text=K.Price(v["price"]);time.Text=live?"Trade  "+v["trade"]:"ET  "+v["time"];
   origin.Text=(live?"A  /  "+v["stage"]+" · OpenD ticks":K.Str(v,"mode")=="B"?"B  /  "+v["name"]:"C  /  Synthetic  ·  "+v["name"])+"   /   "+v["model"];
   holdings.Text="Simulated cash  $"+K.Money(v["cash"])+"      Shares  "+v["quantity"]+"      Avg. cost  "+K.Price(v["cost"]);
   values.Text="Unrealized P&L  "+K.Money(v["pnl"])+"      Realized  "+K.Money(v["realized"])+"      "+(K.D(v["quantity"])>0?"↕ Drag the stop tag. Pale red is a guide only.":"Simulated fills  ·  No fees");
   chart.View=v;chart.Enabled=!dirty;chart.Invalidate();rule.Text=K.Str(v,"status");latest.Text=K.Str(v,"latest");RenderList();
   bool sel=!dirty&&K.Is(v,"ready"),enabled=K.Is(v,"enabled"),lockout=K.Is(v,"blocked"),held=K.D(v["quantity"])>0;
   bool go=sel&&enabled&&!lockout&&K.Is(v,"usable")&&(!finished||K.Is(v,"custom"));bool free=!K.Is(v,"pending");
   buy.Enabled=breakout.Enabled=go&&free;sell.Enabled=go&&held&&free;stop.Enabled=low3.Enabled=low5.Enabled=trail.Enabled=go&&free&&held;
   allow.Enabled=sel&&(!lockout||enabled);allow.Text=enabled?"Pause strategy":"Enable strategy";resume.Enabled=go&&free&&(K.Str(v,"rule")=="PAUSED"||K.Str(v,"rule")=="NEEDS_REVIEW");
   cancelRule.Enabled=sel&&enabled&&K.Str(v,"rule")!=""&&!lockout;reconcile.Enabled=sel;cancelOrder.Enabled=sel&&enabled&&K.Str(v,"canCancel")!="";
   foot.Text=K.Is(v,"barsOnly")?"Minute bars use closing prices only. Enter a buy limit. Plan C cannot chase prices in this mode.":"Leave Limit blank for Plan C buys or market sells.\nFirst bid +0.3%  ·  Cap +1%  ·  Up to 10 replacements in 150s";
   msg.Text=(enabled?"Strategy enabled  ·  ":"Strategy paused  ·  ")+(K.Str(v,"detail")!=""?K.Str(v,"detail"):"The first stop to trigger exits the full position. Breakout buys use Shares and Limit above. Rules apply only in this window.");
  }
  void Save(bool samples){Modal(()=>{var ret=Do(new{op="export",kind=samples?"csv":"report"});if(ret!=null)K.Save(this,K.Str(ret,"content"),samples);});}
  void LoadHistory(){
   if(csv.Length!=0&&MessageBox.Show(this,"Restore the built-in SOXL sample?\nSelect No to choose another CSV file.","Replay source",MessageBoxButtons.YesNo)==DialogResult.Yes){csv="";Pending();return;}
   using(var d=new OpenFileDialog{Title="Choose a single-symbol CSV  ·  time,price or time,symbol,price or 1-minute OHLC",Filter="Historical data (*.csv)|*.csv"}){
    if(d.ShowDialog(this)!=DialogResult.OK)return;
    if(new FileInfo(d.FileName).Length>900000)throw new Exception("The CSV file must be 900 KB or smaller.");
    var text=File.ReadAllText(d.FileName,Encoding.UTF8);if(String.IsNullOrWhiteSpace(text))throw new Exception("The selected file is empty.");csv=text;Pending();
   }
  }
  Form Box(string title,int w,int h){return new Form{Text=title,FormBorderStyle=FormBorderStyle.FixedDialog,AutoScaleMode=AutoScaleMode.None,BackColor=K.Card,ClientSize=new Size(w,h),StartPosition=FormStartPosition.CenterParent,MaximizeBox=false,MinimizeBox=false,Font=K.F(13)};}
  void EditCustom(){using(var d=Box("C   /   Custom prices and fill model",606,429)){
   K.At(K.L(d,"One row per tick (seconds,price). Start at 0. Use a dash for a missing price.",14,true),18,12,570);
   var path=K.T(d,custom);path.Multiline=true;path.TextAlign=HorizontalAlignment.Left;path.ScrollBars=ScrollBars.Vertical;path.MaxLength=240000;path.AcceptsReturn=true;K.At(path,18,55,258,307);
   TextBox initialShares=Field(d,"Initial shares",300,65,184,initial.ToString(),104),budget=Field(d,"Total funds",300,107,184,funds.ToString(CultureInfo.InvariantCulture),104);
   var s=K.S(d,"Next eligible tick","No fills","One partial fill","Lost order response","Lost cancel response","Fill during cancel");s.SelectedIndex=model;K.At(s,300,154,288);
   K.At(K.L(d,"Initial shares use the first price as their cost. The chart starts with 60 synthetic bars.\n\nPlay the saved path or use Send price to replace the remaining ticks.",13),300,192,288,154);
   var ok=K.B(d,"Save and return",()=>{d.DialogResult=DialogResult.OK;},K.Orange);K.At(ok,433,375,155,36);
   if(d.ShowDialog(this)!=DialogResult.OK)return;
   int n=initialShares.Text.Trim()=="0"?0:K.Count(initialShares.Text);double f=K.Parse(budget.Text,"Total funds");
   initial=n;funds=f;model=s.SelectedIndex;custom=path.Text;scenario.SelectedIndex=ids.IndexOf("custom");Pending();
  }}
  void Inject(){using(var d=Box("Send a simulated tick",366,193)){
   var px=Field(d,"Price",22,22,226,K.Price(view["price"]),96);var sec=Field(d,"Delay (sec)",22,65,226,"5",96);
   K.At(K.L(d,"This replaces the remaining ticks. Reset restores them.",12),22,99,332,27);
   K.At(K.B(d,"Send price",()=>{d.DialogResult=DialogResult.OK;},K.Orange),181,137,125,36);
   if(d.ShowDialog(this)==DialogResult.OK)Do(new{op="inject",price=K.Parse(px.Text,"Price"),seconds=K.Count(sec.Text)});
  }}
  void HelpText(){string p=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"README.md");using(var d=Box("Preview.10   /   Strategy Lab guide",Math.Min(820,Screen.FromControl(this).WorkingArea.Width-65),Math.Min(615,Screen.FromControl(this).WorkingArea.Height-65))){var t=K.T(d,"");t.Multiline=true;t.ReadOnly=true;t.MaxLength=200000;t.TextAlign=HorizontalAlignment.Left;t.BackColor=K.Card;t.BorderStyle=BorderStyle.None;t.ScrollBars=ScrollBars.Vertical;t.Text=File.ReadAllText(p).Replace("\r","").Replace("\n","\r\n");t.Select(0,0);d.Padding=new Padding(17);t.Dock=DockStyle.Fill;d.ShowDialog(this);}}
  protected override void OnFormClosing(FormClosingEventArgs e){Stop();timer.Stop();base.OnFormClosing(e);}
  protected override void Dispose(bool disposing){if(disposing&&!disposed){disposed=true;timer.Dispose();if(pipe!=null)pipe.Dispose();}base.Dispose(disposing);}
 }
}

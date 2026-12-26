using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Globalization;
using System.IO;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Map = System.Collections.Generic.Dictionary<string,object>;

namespace Lab10 {
 static class K {
  public static readonly Color Base=C(0x0F1217), Card=C(0x171C23), Layer=C(0x222A34), Edge=C(0x303945), Muted=C(0xA4B3C6), White=C(0xEFF4FA), Orange=C(0xFF953F), Mint=C(0x42D6A1), Red=C(0xFF706B), Blue=C(0x7FB7FF), Violet=C(0xBE9AFA);
  public static Color C(int rgb){return Color.FromArgb(255,(rgb>>16)&255,(rgb>>8)&255,rgb&255);}
  static readonly Dictionary<string,Font> fonts=new Dictionary<string,Font>();
  public static Font F(int n,bool strong=false,bool number=false){string family=number?"Bahnschrift":"Segoe UI";string id=family+n+strong;if(!fonts.ContainsKey(id))fonts[id]=new Font(family,n,strong?FontStyle.Bold:FontStyle.Regular,GraphicsUnit.Pixel);return fonts[id];}
  public static Label L(Control p,string text,int size=13,bool bold=false){Label x=new Label{Text=text,AutoSize=false,TextAlign=ContentAlignment.MiddleLeft,AutoEllipsis=true,ForeColor=White,Font=F(size,bold),UseMnemonic=false};p.Controls.Add(x);return x;}
  public static Button B(Control p,string text,Action action,Color bg=default(Color)){
   Button x=new LabButton{Text=text,FlatStyle=FlatStyle.Flat,BackColor=bg.IsEmpty?Layer:bg,ForeColor=bg.IsEmpty?White:Base,Font=F(13,true),Cursor=Cursors.Hand,UseMnemonic=false,UseVisualStyleBackColor=false,Padding=Padding.Empty,Margin=Padding.Empty,AutoEllipsis=true};x.FlatAppearance.BorderSize=0;x.Click+=(a,b)=>action();p.Controls.Add(x);return x;
  }
  public static TextBox T(Control p,string val){var t=new TextBox{Text=val,BackColor=Base,ForeColor=White,BorderStyle=BorderStyle.FixedSingle,Font=F(15),TextAlign=HorizontalAlignment.Center,MaxLength=10};t.Enter+=(a,b)=>t.SelectAll();p.Controls.Add(t);return t;}
  public static Picker S(Control p,params string[] labels){var x=new Picker();p.Controls.Add(x);x.Items.AddRange(labels);if(labels.Length>0)x.SelectedIndex=0;return x;}
  public static Panel P(Control p){var t=new Panel{BackColor=Card};p.Controls.Add(t);return t;}
  public static void At(Control x,int a,int b,int w,int h=30){x.SetBounds(a,b,w,h);}
  public static void Select(Button b,bool on){b.BackColor=on?C(0x403126):Layer;b.ForeColor=on?Orange:White;b.FlatAppearance.BorderColor=on?Orange:Layer;b.FlatAppearance.BorderSize=on?1:0;}
  public static double D(object n){return Convert.ToDouble(n,CultureInfo.InvariantCulture);}
  public static double Parse(string s,string what){double n;if(!double.TryParse(s.Trim(),NumberStyles.AllowDecimalPoint,CultureInfo.InvariantCulture,out n)||n<=0||n>100000000)throw new Exception(what+" must be a positive number.");return n;}
  public static int Count(string s){int n;if(!int.TryParse(s.Trim(),out n)||n<1||n>100000)throw new Exception("Enter a whole number from 1 to 100,000.");return n;}
  public static string Price(object x){return x==null?"—":D(x).ToString("0.00##",CultureInfo.InvariantCulture);}
  public static string Money(object x){return x==null?"—":D(x).ToString("#,0.00",CultureInfo.InvariantCulture);}
  public static string Str(Map m,string key){return m!=null&&m.ContainsKey(key)&&m[key]!=null?m[key].ToString():"";}
  public static bool Is(Map m,string key){return m!=null&&m.ContainsKey(key)&&object.Equals(m[key],true);}
  public static object[] Arr(Map m,string key){return (object[])m[key];}
  public static bool Ask(IWin32Window owner,string msg){return MessageBox.Show(owner,msg,"Strategy Lab  ·  Local simulation",MessageBoxButtons.OKCancel,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)==DialogResult.OK;}
  public static void Info(IWin32Window owner,string msg){MessageBox.Show(owner,msg,"TradingSys  |  Strategy Lab",MessageBoxButtons.OK,MessageBoxIcon.Information);}
  public static void Save(IWin32Window owner,string content,bool csv){
   using(var d=new SaveFileDialog{FileName="Lab10-"+DateTime.Now.ToString("yyyyMMdd-HHmmss")+(csv?".csv":".txt"),Filter=csv?"Market data (*.csv)|*.csv":"Simulation report (*.txt)|*.txt",AddExtension=true,OverwritePrompt=true}){
    if(d.ShowDialog(owner)!=DialogResult.OK)return;
    using(var f=new FileStream(d.FileName,FileMode.CreateNew,FileAccess.Write))using(var w=new StreamWriter(f,new UTF8Encoding(true)))w.Write(content);
   }
  }
 }
 sealed class Picker:Button {
  public readonly List<string> Items=new List<string>();int selected=-1;
  public event EventHandler SelectedIndexChanged;
  public int SelectedIndex {get{return selected;}set{if(value==selected)return;selected=value;Text=selected>=0?Items[selected]:"";Invalidate();if(SelectedIndexChanged!=null)SelectedIndexChanged(this,EventArgs.Empty);}}
  public Picker(){Font=K.F(13);FlatStyle=FlatStyle.Flat;FlatAppearance.BorderSize=0;BackColor=K.Layer;ForeColor=K.White;TextAlign=ContentAlignment.MiddleLeft;Cursor=Cursors.Hand;Padding=new Padding(4,0,19,0);UseMnemonic=false;}
  protected override void OnPaint(PaintEventArgs e){base.OnPaint(e);int x=Width-13,y=Height/2;using(var b=new SolidBrush(K.Muted))e.Graphics.FillPolygon(b,new[]{new Point(x-4,y-2),new Point(x+4,y-2),new Point(x,y+3)});}
  protected override void OnClick(EventArgs e){
   var menu=new ContextMenuStrip{ShowImageMargin=false,Font=Font,BackColor=K.Layer,ForeColor=K.White,RenderMode=ToolStripRenderMode.System};
   for(int i=0;i<Items.Count;i++){
    int index=i;var row=menu.Items.Add((i==selected?"●  ":"    ")+Items[i]);row.ForeColor=i==selected?K.Orange:K.White;row.BackColor=K.Layer;row.Click+=(s,a)=>SelectedIndex=index;
   }
   menu.Closed+=(s,a)=>BeginInvoke(new Action(menu.Dispose));menu.Show(this,new Point(0,Height));
  }
 }
 sealed class LabButton:Button {
  protected override void OnPaint(PaintEventArgs e){if(Enabled){base.OnPaint(e);return;}e.Graphics.Clear(K.C(0x202631));TextRenderer.DrawText(e.Graphics,Text,Font,ClientRectangle,K.C(0x8391A2),TextFormatFlags.HorizontalCenter|TextFormatFlags.VerticalCenter);}
 }
 sealed class Pipe:IDisposable {
  private readonly JavaScriptSerializer json=new JavaScriptSerializer{MaxJsonLength=6000000};
  private readonly Process proc;
  public Pipe(){
   string root=AppDomain.CurrentDomain.BaseDirectory;
   var exe=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),"nodejs","node.exe");
   if(!File.Exists(exe))throw new Exception("Install 64-bit Node.js 22 or later in its default location. No quote feed was started.");
   var ps=new ProcessStartInfo(exe,"\""+Path.Combine(root,"src","bridge.cjs")+"\""){WorkingDirectory=root,UseShellExecute=false,RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true,CreateNoWindow=true,StandardOutputEncoding=new UTF8Encoding(false)};
   ps.EnvironmentVariables.Remove("NODE_OPTIONS");ps.EnvironmentVariables.Remove("NODE_PATH");ps.EnvironmentVariables.Remove("NODE_V8_COVERAGE");
   proc=Process.Start(ps);proc.BeginErrorReadLine();
  }
  public Map Send(object req){
   string line=json.Serialize(req);byte[] bytes=Encoding.UTF8.GetBytes(line+"\n");
   var t=Task.Run(()=>{var stream=proc.StandardInput.BaseStream;stream.Write(bytes,0,bytes.Length);stream.Flush();return proc.StandardOutput.ReadLine();});
   if(!t.Wait(7500)){Dispose();throw new Exception("The simulation engine timed out. Close this window. Your request will not be sent again.");}
   if(t.Result==null)throw new Exception("The simulation engine has stopped. Reopen Strategy Lab.");
   return json.DeserializeObject(t.Result) as Map;
  }
  bool disposed;
  public void Dispose(){if(disposed)return;disposed=true;try{proc.StandardInput.Close();if(!proc.WaitForExit(3300)&&!proc.HasExited)proc.Kill();}catch{}proc.Dispose();}
 }
 sealed class Chart:Control {
  public Map View;public int Period=1;public Action<double> Dragged;
  bool moving;double val,hi,lo;int bottom;Rectangle tag;int span=68;
  static readonly TimeZoneInfo zone=TimeZoneInfo.FindSystemTimeZoneById("Eastern Standard Time");
  public Chart(){SetStyle(ControlStyles.UserPaint|ControlStyles.OptimizedDoubleBuffer|ControlStyles.AllPaintingInWmPaint|ControlStyles.ResizeRedraw,true);BackColor=K.Card;Cursor=Cursors.Default;AccessibleName="Candlestick chart with a draggable price stop";}
  static void TextAt(Graphics g,string text,int x,int y,Color color,int size=12){TextRenderer.DrawText(g,text,K.F(size,false,true),new Point(x,y),color,TextFormatFlags.NoPadding);}
  const int axisWidth=96;
  int Y(double v){return (int)Math.Round(14+Math.Max(0,Math.Min(1,(hi-v)/(hi-lo)))*(bottom-14));}
  public bool Dragging{get{return moving;}}
  public Rectangle HandleRect{get{return tag;}}
  public void BeginDrag(Point p){if(tag.Contains(p)&&View!=null&&K.Is(View,"enabled")&&K.Is(View,"usable")){moving=true;Capture=true;MoveDrag(p);}}
  public void MoveDrag(Point p){if(!moving)return;val=Math.Round(Math.Max(0.01,hi-Math.Min(1,Math.Max(0,(p.Y-14.0)/(bottom-14)))*(hi-lo)),2);Invalidate();}
  public void EndDrag(){if(!moving)return;moving=false;Capture=false;Invalidate();if(Dragged!=null)Dragged(val);}
  protected override void OnMouseDown(MouseEventArgs e){base.OnMouseDown(e);if(e.Button==MouseButtons.Left)BeginDrag(e.Location);}
  protected override void OnMouseUp(MouseEventArgs e){base.OnMouseUp(e);if(e.Button==MouseButtons.Left)EndDrag();}
  protected override void OnMouseCaptureChanged(EventArgs e){if(!Capture&&moving){moving=false;Invalidate();}base.OnMouseCaptureChanged(e);}
  protected override void OnMouseMove(MouseEventArgs e){base.OnMouseMove(e);Cursor=moving||tag.Contains(e.Location)?Cursors.SizeNS:Cursors.Default;MoveDrag(e.Location);}
  protected override void OnMouseWheel(MouseEventArgs e){span=Math.Max(12,Math.Min(220,span+(e.Delta>0?-8:8)));Invalidate();}
  // Leave the draggable stop at its true price. Only move the text for nearby levels.
  readonly List<int> axisLabels=new List<int>();
  bool FreeLabel(int y){return y>=9&&y<=bottom+3&&axisLabels.TrueForAll(other=>Math.Abs(y-other)>=19);}
  void Level(Graphics g,double price,Color c,string name,bool draggable){
   if(!(price>0)||price>hi||price<lo)return;int y=Y(price);int edge=Width-axisWidth;
   using(Pen pen=new Pen(c,1)){pen.DashStyle=DashStyle.Dash;g.DrawLine(pen,9,y,edge,y);}
   if(draggable){axisLabels.Add(y);tag=new Rectangle(edge,y-11,axisWidth-4,22);using(var b=new SolidBrush(c))g.FillRectangle(b,tag);TextAt(g,"↕ "+K.Price(price),edge+5,y-8,K.Base,13);}
   else{
    int labelY=y;
    for(int d=1;d<bottom&&!FreeLabel(labelY);d++)labelY=FreeLabel(y-d)?y-d:y+d;
    axisLabels.Add(labelY);
    if(labelY!=y)using(var pen=new Pen(c))g.DrawLine(pen,edge-5,y,edge,labelY);
    TextAt(g,name+" "+K.Price(price),edge+2,labelY-8,c);
   }
  }
  protected override void OnPaint(PaintEventArgs e){
   var g=e.Graphics;g.Clear(BackColor);tag=Rectangle.Empty;if(View==null||Width<250||Height<70)return;
   var rows=new List<double[]>();long bucket=60000L*Period;
   foreach(object[] a in K.Arr(View,"bars")){
    long t=(long)K.D(a[0])/bucket*bucket;double o=K.D(a[1]),h=K.D(a[2]),l=K.D(a[3]),c=K.D(a[4]);
    if(rows.Count!=0&&rows[rows.Count-1][0]==t){var r=rows[rows.Count-1];r[2]=Math.Max(r[2],h);r[3]=Math.Min(r[3],l);r[4]=c;}else rows.Add(new double[]{t,o,h,l,c});
   }
   if(rows.Count>span)rows.RemoveRange(0,rows.Count-span);
   if(rows.Count==0){TextRenderer.DrawText(g,"Waiting for market data",K.F(15),ClientRectangle,K.Muted,TextFormatFlags.HorizontalCenter|TextFormatFlags.VerticalCenter);return;}
   int right=Width-axisWidth-2;bottom=Height-29;double mark=K.D(View["price"]);bool held=K.D(View["quantity"])>0;
   double handle=K.D(View["stop"]);bool set=handle>0;if(!set&&held&&mark>0)handle=Math.Round(mark*.99,2);
   if(!moving){hi=0;lo=double.MaxValue;foreach(var a in rows){hi=Math.Max(hi,a[2]);lo=Math.Min(lo,a[3]);}
    foreach(double n in new double[]{mark,handle,K.D(View["lower"]),K.D(View["trail"]),K.D(View["breakout"])})if(n>0){hi=Math.Max(hi,n);lo=Math.Min(lo,n);}
    double pad=Math.Max((hi-lo)*.13,hi*.001);hi+=pad;lo-=pad;
   }
   using(var grid=new Pen(K.Edge)){for(int i=0;i<4;i++){double v=hi-(hi-lo)*i/3;int y=Y(v);g.DrawLine(grid,7,y,right,y);}}
   double step=(right-12.0)/Math.Max(10,rows.Count);int w=Math.Max(2,Math.Min(14,(int)(step*.65)));
   for(int i=0;i<rows.Count;i++){
    double[] r=rows[i];int x=right-3-(int)((rows.Count-i-.5)*step);Color c=r[4]>=r[1]?K.Mint:K.Red;
    using(var pen=new Pen(c))using(var b=new SolidBrush(c)){g.DrawLine(pen,x,Y(r[2]),x,Y(r[3]));g.FillRectangle(b,x-w/2,Math.Min(Y(r[1]),Y(r[4])),w,Math.Max(2,Math.Abs(Y(r[1])-Y(r[4]))));}
    if(i==0||i==rows.Count-1||i==rows.Count/2&&rows.Count>=7){var t=DateTimeOffset.FromUnixTimeMilliseconds((long)(r[0]-K.D(View["offset"])));TextAt(g,TimeZoneInfo.ConvertTime(t,zone).ToString("HH:mm"),Math.Max(8,x-13),bottom+7,K.Muted);}
   }
   axisLabels.Clear();
   if(held&&handle>0&&mark>0&&K.Is(View,"enabled")&&!K.Is(View,"pending")&&!K.Is(View,"blocked"))Level(g,moving?val:handle,set||moving?K.Red:K.C(0xB68383),"",true);
   Level(g,K.D(View["lower"]),K.Blue,"Low",false);Level(g,K.D(View["trail"]),K.Violet,"Trail",false);Level(g,K.D(View["breakout"]),K.Orange,"Buy",false);
   for(int i=0;i<4;i++){double v=hi-(hi-lo)*i/3;int y=Y(v);if(FreeLabel(y))TextAt(g,K.Price(v),right+6,y-8,K.Muted);}
   if(mark>0){using(var b=new SolidBrush(K.Orange))g.FillEllipse(b,right-7,Y(mark)-4,8,8);}
  }
 }
}

using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Windows.Forms;
using Map=System.Collections.Generic.Dictionary<string,object>;
[assembly:System.Reflection.AssemblyTitle("TradingSys Strategy Lab (English)")]
[assembly:System.Reflection.AssemblyCopyright("Copyright (c) 2026 BoqiangChen815")]
[assembly:System.Reflection.AssemblyMetadata("SPDX-License-Identifier","MIT OR GPL-3.0-only")]
[assembly:System.Reflection.AssemblyVersion("2.0.0.10")]
[assembly:System.Reflection.AssemblyInformationalVersion("2.0.0-preview.10")]
namespace Lab10 {
 sealed partial class Desk {
  int checks;
  void Must(bool valid,string what){if(!valid)throw new Exception(what);checks++;}
  void SaveShot(string folder,string name){
   LayoutAll();root.PerformLayout();using(var bmp=new Bitmap(root.Width,root.Height)){
    root.DrawToBitmap(bmp,root.ClientRectangle);
    Must(!Visible&&root.Width>=976&&chart.Height>96,"hidden layout");
    foreach(Control p in root.Controls)foreach(Control item in p.Controls){if(item.Right>p.Width+1||item.Bottom>p.Height+1)throw new Exception("outside: "+item.Text+" "+item.Bounds+" in "+p.Size);checks++;}
    if(!String.IsNullOrEmpty(folder)){using(var file=new FileStream(Path.Combine(folder,name+".png"),FileMode.CreateNew))bmp.Save(file,ImageFormat.Png);}
   }
  }
  public void Review(string folder){
   if(!review)throw new Exception();
   var create=typeof(Control).GetMethod("CreateControl",System.Reflection.BindingFlags.Instance|System.Reflection.BindingFlags.NonPublic,null,new Type[]{typeof(bool)},null);
   create.Invoke(this,new object[]{true});
   Must(K.Is(view,"demo")&&K.Str(view,"mode")=="C"&&!running,"startup without feed");
   SaveShot(folder,"home");Do(new{op="demo"});
   for(int i=0;i<5;i++)Do(new{op="play",ms=320,speed=30});
   tab=1;Render();Must(K.Arr(view,"records").Length>=2,"repost");SaveShot(folder,"chase");
   scenario.SelectedIndex=ids.IndexOf("price");Setup(false);Period(3);Do(new{op="demo"});SaveShot(folder,"price");
   Rectangle tag=chart.HandleRect;Must(!tag.IsEmpty,"stop handle");
   double seen=0;chart.Dragged=x=>seen=x;chart.BeginDrag(new Point(tag.X+5,tag.Y+8));chart.MoveDrag(new Point(tag.X+5,tag.Y+18));chart.EndDrag();
   Must(seen>0&&seen<29.8,"drag down");SetStop(seen);Must(K.D(view["stop"])==seen,"price stop update");
   scenario.SelectedIndex=ids.IndexOf("mix");Setup(false);Do(new{op="demo"});Do(new{op="play",ms=1500,speed=30});SaveShot(folder,"mix");
   scenario.SelectedIndex=ids.IndexOf("order");Setup(false);limit.Text="30.05";Trade("buy");Do(new{op="step"});Must(K.D(view["quantity"])==1,"1 share");limit.Clear();Trade("sell-all");Do(new{op="step"});Must(K.D(view["quantity"])==0&&K.Arr(view,"trades").Length==2,"close");
   Choose(1);Setup(false);Must(K.Str(view,"mode")=="B"&&K.D(view["count"])==25&&!K.Is(view,"demo"),"history");
   Must(K.D(view["price"])==30&&K.Str(view,"time")=="10:00:00"&&K.Str(view,"name").Contains("Synthetic replay"),"synthetic replay origin");
   Do(new{op="play",ms=1400,speed=30});SaveShot(folder,"history");
   Choose(2);scenario.SelectedIndex=ids.IndexOf("custom");Setup(false);Do(new{op="inject",price=31.25,seconds=5});Must(K.D(view["price"])==31.25,"custom");
   scenario.SelectedIndex=ids.IndexOf("low5");Setup(false);Do(new{op="demo"});Period(5);ClientSize=new Size(1020,605);SaveShot(folder,"small");
   Choose(0);Must(dirty&&!buy.Enabled&&!play.Enabled&&K.Str(view,"mode")=="C","selecting A does not activate feed");
   Must(!Visible&&!running,"window remained hidden");
   if(!String.IsNullOrEmpty(folder))File.WriteAllText(Path.Combine(folder,"checks.txt"),"PASS: "+checks+" checks · hidden native WinForms · Node stdio · no feed\r\n");
  }
 }
 static class Program {
  [STAThread] public static int Main(string[] args){
   Application.EnableVisualStyles();Application.SetCompatibleTextRenderingDefault(false);
   bool offline=args.Length>0&&args[0]=="--offline-check";
   if(args.Length>0&&(!offline||args.Length>2))return 2;
   try{using(var desk=new Desk(offline)){if(offline)desk.Review(args.Length==2?args[1]:null);else Application.Run(desk);}return 0;}
   catch(Exception e){if(offline){Console.Error.WriteLine(e.ToString());return 1;}K.Info(null,e.GetBaseException().Message);return 1;}
  }
 }
}

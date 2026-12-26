$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot -Parent
if((Resolve-Path .).Path -ne $root){throw 'Run from the Preview.10 project root'}
$compiler=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$ico=Join-Path $root 'ui\Lab10.ico'
if(!(Test-Path $ico)){
 Add-Type -AssemblyName System.Drawing
 $dest=[IO.BinaryWriter]::new([IO.File]::Open($ico,[IO.FileMode]::CreateNew))
 try{
  $sizes=16,24,32,48,64,128,256
  $images=@();$pos=6+16*$sizes.Count
  $dest.Write([uint16]0);$dest.Write([uint16]1);$dest.Write([uint16]$sizes.Count)
  foreach($n in $sizes){
   $im=[Drawing.Bitmap]::new($n,$n);$g=[Drawing.Graphics]::FromImage($im)
   $g.SmoothingMode='AntiAlias';$g.TextRenderingHint='AntiAliasGridFit';$g.ScaleTransform($n/256,$n/256)
   $dark=[Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(23,28,35));$orange=[Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(255,149,63));$mint=[Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(66,214,161))
   $g.FillEllipse($dark,3,3,250,250);$g.FillPolygon($mint,[Drawing.Point[]]@([Drawing.Point]::new(98,28),[Drawing.Point]::new(98,99),[Drawing.Point]::new(161,64)))
   $g.FillRectangle($orange,66,79,11,26);$g.FillRectangle($orange,59,72,24,20)
   $g.FillRectangle($orange,176,45,11,54);$g.FillRectangle($orange,169,56,24,28)
   $font=[Drawing.Font]::new('Arial',139,[Drawing.FontStyle]::Bold,[Drawing.GraphicsUnit]::Pixel);$g.DrawString('10',$font,$orange,27,79)
   $g.Dispose();$font.Dispose();$dark.Dispose();$orange.Dispose();$mint.Dispose();$mem=[IO.MemoryStream]::new();$im.Save($mem,[Drawing.Imaging.ImageFormat]::Png);$im.Dispose();$images+=,$mem.ToArray();$mem.Dispose()
   $len=$images[-1].Length;$dest.Write([byte]($n % 256));$dest.Write([byte]($n % 256));$dest.Write([uint16]0);$dest.Write([uint16]1);$dest.Write([uint16]32);$dest.Write([uint32]$len);$dest.Write([uint32]$pos);$pos+=$len
  }
  foreach($arr in $images){$dest.Write([byte[]]$arr)}
 }finally{$dest.Dispose()}
}
& $compiler /nologo /codepage:65001 /optimize+ /t:winexe /platform:x64 /warnaserror /out:TradingSys-Lab10.exe /win32icon:ui\Lab10.ico /r:System.Web.Extensions.dll /r:System.Windows.Forms.dll /r:System.Drawing.dll ui\*.cs
exit $LASTEXITCODE

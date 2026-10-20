# Génère le logo et les icônes de l'application à partir de assets/logo-source.jpg (logo bleu sur fond blanc).
#   powershell -ExecutionPolicy Bypass -File tools\make_logo.ps1
# Sorties dans public/ : logo.png (logo complet, fond transparent), logo-symbole.png, favicon.ico, favicon-16/32.png,
# apple-touch-icon.png, icon-192.png, icon-512.png, icon-maskable-512.png.
# Utilise uniquement System.Drawing (inclus dans Windows) : aucune dépendance à installer.
param([string]$Source = "$PSScriptRoot\..\assets\logo-source.jpg", [string]$Sortie = "$PSScriptRoot\..\public")
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @"
using System; using System.Drawing; using System.Drawing.Drawing2D; using System.Drawing.Imaging; using System.IO; using System.Collections.Generic;
public static class Logo {
  public static byte[] Couleur;   // couleur du logo (R,G,B)

  // Fond blanc -> transparent ; l'opacité vient de l'écart au blanc, la couleur reste celle du logo (bords lissés conservés).
  public static Bitmap Transparent(string chemin) {
    using (var src = new Bitmap(chemin)) {
      int w = src.Width, h = src.Height;
      var sd = src.LockBits(new Rectangle(0,0,w,h), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
      byte[] px = new byte[sd.Stride * h]; System.Runtime.InteropServices.Marshal.Copy(sd.Scan0, px, 0, px.Length); src.UnlockBits(sd);
      // couleur du logo = moyenne des pixels les plus sombres (aplat bleu)
      long r=0,g=0,b=0,n=0;
      for (int i = 0; i < px.Length; i += 4) { if (px[i+2] < 80) { b+=px[i]; g+=px[i+1]; r+=px[i+2]; n++; } }
      Couleur = new byte[]{ (byte)(r/n), (byte)(g/n), (byte)(b/n) };
      double plage = 255.0 - Couleur[0];
      var res = new Bitmap(w, h, PixelFormat.Format32bppArgb);
      var rd = res.LockBits(new Rectangle(0,0,w,h), ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
      byte[] o = new byte[rd.Stride * h];
      for (int y = 0; y < h; y++) for (int x = 0; x < w; x++) {
        int i = y*sd.Stride + x*4; int j = y*rd.Stride + x*4;
        double a = (255.0 - px[i+2]) / plage; if (a < 0.03) a = 0; if (a > 1) a = 1;
        o[j] = Couleur[2]; o[j+1] = Couleur[1]; o[j+2] = Couleur[0]; o[j+3] = (byte)Math.Round(a*255);
      }
      System.Runtime.InteropServices.Marshal.Copy(o, 0, rd.Scan0, o.Length); res.UnlockBits(rd);
      return res;
    }
  }
  static bool LigneVide(byte[] px, int stride, int w, int y) { for (int x = 0; x < w; x++) if (px[y*stride + x*4 + 3] > 24) return false; return true; }
  static byte[] Octets(Bitmap bmp, out int stride, out BitmapData d) {
    d = bmp.LockBits(new Rectangle(0,0,bmp.Width,bmp.Height), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
    stride = d.Stride; byte[] px = new byte[d.Stride*bmp.Height]; System.Runtime.InteropServices.Marshal.Copy(d.Scan0, px, 0, px.Length); bmp.UnlockBits(d); return px;
  }
  // Zone utile (opacité > seuil) entre les lignes y0 et y1
  public static Rectangle Zone(Bitmap bmp, int y0, int y1) {
    BitmapData d; int stride; var px = Octets(bmp, out stride, out d);
    int minx = bmp.Width, maxx = -1, miny = y1, maxy = y0;
    for (int y = y0; y < y1; y++) for (int x = 0; x < bmp.Width; x++) if (px[y*stride + x*4 + 3] > 24) { if (x<minx) minx=x; if (x>maxx) maxx=x; if (y<miny) miny=y; if (y>maxy) maxy=y; }
    return new Rectangle(minx, miny, maxx-minx+1, maxy-miny+1);
  }
  // Première ligne vide entre le symbole et le texte (le plus grand blanc vertical)
  public static int CoupureSymboleTexte(Bitmap bmp) {
    BitmapData d; int stride; var px = Octets(bmp, out stride, out d);
    int best = 0, bestStart = 0, cur = 0, start = 0; bool dans = false;
    for (int y = 0; y < bmp.Height; y++) {
      bool v = LigneVide(px, stride, bmp.Width, y);
      if (v && !dans) { dans = true; start = y; cur = 0; }
      if (v) cur++; else dans = false;
      if (dans && cur > best) { best = cur; bestStart = start; }
    }
    return bestStart + best / 2;
  }
  public static Bitmap Recadrer(Bitmap bmp, Rectangle r) { return bmp.Clone(r, PixelFormat.Format32bppArgb); }

  static void Qualite(Graphics g) { g.SmoothingMode = SmoothingMode.HighQuality; g.InterpolationMode = InterpolationMode.HighQualityBicubic; g.PixelOffsetMode = PixelOffsetMode.HighQuality; g.CompositingQuality = CompositingQuality.HighQuality; }
  public static Bitmap Redimensionner(Bitmap bmp, int largeur) {
    int h = (int)Math.Round((double)bmp.Height * largeur / bmp.Width);
    var res = new Bitmap(largeur, h, PixelFormat.Format32bppArgb);
    using (var g = Graphics.FromImage(res)) { Qualite(g); g.Clear(Color.Transparent); g.DrawImage(bmp, 0, 0, largeur, h); }
    return res;
  }
  // Tuile carrée blanche (coins arrondis ou non) avec le symbole centré ; marge = part de la tuile laissée vide autour
  public static Bitmap Tuile(Bitmap symbole, int taille, double marge, bool arrondi) {
    var res = new Bitmap(taille, taille, PixelFormat.Format32bppArgb);
    using (var g = Graphics.FromImage(res)) {
      Qualite(g); g.Clear(Color.Transparent);
      using (var fond = new SolidBrush(Color.White)) {
        if (arrondi) {
          float rayon = taille * 0.22f; var p = new GraphicsPath();
          p.AddArc(0,0,rayon*2,rayon*2,180,90); p.AddArc(taille-rayon*2,0,rayon*2,rayon*2,270,90);
          p.AddArc(taille-rayon*2,taille-rayon*2,rayon*2,rayon*2,0,90); p.AddArc(0,taille-rayon*2,rayon*2,rayon*2,90,90); p.CloseFigure();
          g.FillPath(fond, p);
        } else g.FillRectangle(fond, 0, 0, taille, taille);
      }
      double cote = taille * (1 - 2*marge); double ech = Math.Min(cote / symbole.Width, cote / symbole.Height);
      int w = (int)Math.Round(symbole.Width*ech), h = (int)Math.Round(symbole.Height*ech);
      g.DrawImage(symbole, (taille-w)/2, (taille-h)/2, w, h);
    }
    return res;
  }
  public static byte[] Png(Bitmap bmp) { using (var ms = new MemoryStream()) { bmp.Save(ms, ImageFormat.Png); return ms.ToArray(); } }
  public static byte[] Ico(List<byte[]> pngs, int[] tailles) {
    using (var ms = new MemoryStream()) using (var w = new BinaryWriter(ms)) {
      w.Write((short)0); w.Write((short)1); w.Write((short)pngs.Count);
      int off = 6 + 16*pngs.Count;
      for (int i = 0; i < pngs.Count; i++) { w.Write((byte)tailles[i]); w.Write((byte)tailles[i]); w.Write((byte)0); w.Write((byte)0); w.Write((short)1); w.Write((short)32); w.Write(pngs[i].Length); w.Write(off); off += pngs[i].Length; }
      foreach (var p in pngs) w.Write(p);
      return ms.ToArray();
    }
  }
}
"@

if (-not (Test-Path $Source)) { throw "Source introuvable : $Source" }
$Sortie = (Resolve-Path $Sortie).Path
$ecrire = { param($nom, $octets) [System.IO.File]::WriteAllBytes((Join-Path $Sortie $nom), $octets); "{0,-24} {1,7} octets" -f $nom, $octets.Length }

$plein = [Logo]::Transparent((Resolve-Path $Source).Path)
"Couleur du logo : #{0:X2}{1:X2}{2:X2}" -f [Logo]::Couleur[0], [Logo]::Couleur[1], [Logo]::Couleur[2]
$coupure = [Logo]::CoupureSymboleTexte($plein)
$zoneSymbole = [Logo]::Zone($plein, 0, $coupure)
$zoneTexte = [Logo]::Zone($plein, $coupure, $plein.Height)
$zoneTout = [Logo]::Zone($plein, 0, $plein.Height)
"Symbole : $zoneSymbole | Texte : $zoneTexte"

$logoComplet = [Logo]::Recadrer($plein, $zoneTout)
$symbole = [Logo]::Recadrer($plein, $zoneSymbole)
& $ecrire 'logo.png' ([Logo]::Png([Logo]::Redimensionner($logoComplet, 900)))
& $ecrire 'logo-symbole.png' ([Logo]::Png([Logo]::Redimensionner($symbole, 512)))

# Icônes d'onglet : tuile blanche (lisible sur onglet clair ou sombre), symbole seul
$tailles = @(16, 32, 48); $pngs = New-Object 'System.Collections.Generic.List[byte[]]'
foreach ($t in $tailles) { $pngs.Add([Logo]::Png([Logo]::Tuile($symbole, $t, 0.06, $true))) }
& $ecrire 'favicon.ico' ([Logo]::Ico($pngs, $tailles))
& $ecrire 'favicon-16.png' $pngs[0]
& $ecrire 'favicon-32.png' $pngs[1]
& $ecrire 'apple-touch-icon.png' ([Logo]::Png([Logo]::Tuile($symbole, 180, 0.13, $false)))   # iOS arrondit lui-même
& $ecrire 'icon-192.png' ([Logo]::Png([Logo]::Tuile($symbole, 192, 0.12, $true)))
& $ecrire 'icon-512.png' ([Logo]::Png([Logo]::Tuile($symbole, 512, 0.12, $true)))
& $ecrire 'icon-maskable-512.png' ([Logo]::Png([Logo]::Tuile($symbole, 512, 0.22, $false))) # zone sûre Android : 80 % centraux

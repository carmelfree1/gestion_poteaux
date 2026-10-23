# Génère le logo et les icônes de l'application à partir de assets/logo-source-badge.jpg
# (badge circulaire déjà complet, photo + texte, sans fond à détourer — contrairement à make_logo.ps1).
#   powershell -ExecutionPolicy Bypass -File tools\make_logo_badge.ps1
# Sorties dans public/ : logo.png, logo-symbole.png, favicon.ico, favicon-16/32.png,
# apple-touch-icon.png, icon-192.png, icon-512.png, icon-maskable-512.png.
param([string]$Source = "$PSScriptRoot\..\assets\logo-source-badge.jpg", [string]$Sortie = "$PSScriptRoot\..\public")
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @"
using System; using System.Drawing; using System.Drawing.Drawing2D; using System.Drawing.Imaging; using System.IO; using System.Collections.Generic;
public static class LogoBadge {
  static void Qualite(Graphics g) { g.SmoothingMode = SmoothingMode.HighQuality; g.InterpolationMode = InterpolationMode.HighQualityBicubic; g.PixelOffsetMode = PixelOffsetMode.HighQuality; g.CompositingQuality = CompositingQuality.HighQuality; }
  // Tuile carrée blanche (coins arrondis ou non) avec le badge centré ; marge = part de la tuile laissée vide autour
  public static Bitmap Tuile(Bitmap badge, int taille, double marge, bool arrondi) {
    var res = new Bitmap(taille, taille, PixelFormat.Format32bppArgb);
    using (var g = Graphics.FromImage(res)) {
      Qualite(g); g.Clear(Color.Transparent);
      using (var fond = new SolidBrush(Color.White)) {
        if (arrondi) {
          float rayon = taille * 0.22f; var p = new GraphicsPath();
          p.AddArc(0,0,rayon*2,rayon*2,180,90); p.AddArc(taille-rayon*2,0,rayon*2,rayon*2,270,90);
          p.AddArc(taille-rayon*2,taille-rayon*2,rayon*2,rayon*2,0,90); p.AddArc(0,taille-rayon*2,rayon*2,rayon*2,90,90); p.CloseFigure();
          g.FillPath(fond, p);
        } else g.FillEllipse(fond, 0, 0, taille, taille);
      }
      double cote = taille * (1 - 2*marge); double ech = Math.Min(cote / badge.Width, cote / badge.Height);
      int w = (int)Math.Round(badge.Width*ech), h = (int)Math.Round(badge.Height*ech);
      // le badge est déjà circulaire (coins blancs) : on le dessine tel quel, sans détourage
      g.DrawImage(badge, (taille-w)/2, (taille-h)/2, w, h);
    }
    return res;
  }
  public static Bitmap Redimensionner(Bitmap bmp, int largeur) {
    int h = (int)Math.Round((double)bmp.Height * largeur / bmp.Width);
    var res = new Bitmap(largeur, h, PixelFormat.Format32bppArgb);
    using (var g = Graphics.FromImage(res)) { Qualite(g); g.Clear(Color.Transparent); g.DrawImage(bmp, 0, 0, largeur, h); }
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

$badge = New-Object System.Drawing.Bitmap((Resolve-Path $Source).Path)
"Badge source : $($badge.Width) x $($badge.Height)"

# Logo complet (non utilisé par l'application elle-même, conservé pour référence/documentation) : taille modérée, le badge est une photo (PNG lourd sinon)
& $ecrire 'logo.png' ([LogoBadge]::Png([LogoBadge]::Tuile($badge, 500, 0.03, $false)))
# Symbole (barre de menu, en-tête mobile, page de connexion) : affiché au maximum à 84 px -> 220 px suffit (net sur écrans rétina), fichier léger
& $ecrire 'logo-symbole.png' ([LogoBadge]::Png([LogoBadge]::Tuile($badge, 220, 0.03, $false)))

# Icônes d'onglet / application : tuile avec le badge centré, lisible sur fond clair ou sombre
$tailles = @(16, 32, 48); $pngs = New-Object 'System.Collections.Generic.List[byte[]]'
foreach ($t in $tailles) { $pngs.Add([LogoBadge]::Png([LogoBadge]::Tuile($badge, $t, 0.04, $true))) }
& $ecrire 'favicon.ico' ([LogoBadge]::Ico($pngs, $tailles))
& $ecrire 'favicon-16.png' $pngs[0]
& $ecrire 'favicon-32.png' $pngs[1]
& $ecrire 'apple-touch-icon.png' ([LogoBadge]::Png([LogoBadge]::Tuile($badge, 180, 0.08, $false)))   # iOS arrondit lui-même
& $ecrire 'icon-192.png' ([LogoBadge]::Png([LogoBadge]::Tuile($badge, 192, 0.06, $true)))
& $ecrire 'icon-512.png' ([LogoBadge]::Png([LogoBadge]::Tuile($badge, 512, 0.06, $true)))
& $ecrire 'icon-maskable-512.png' ([LogoBadge]::Png([LogoBadge]::Tuile($badge, 512, 0.22, $false))) # zone sûre Android : 80 % centraux

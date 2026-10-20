# Enregistre l'adresse de la base Neon dans .env.production SANS passer par un éditeur (saisie masquée, rien n'est affiché).
#   powershell -ExecutionPolicy Bypass -File tools\definir_url_neon.ps1
# - vérifie l'adresse, impose ?sslmode=verify-full, retire channel_binding (ignoré par le pilote), convertit une adresse « pooler » en connexion directe.
# - ne modifie que la ligne DATABASE_URL= du fichier.
param([string]$Fichier = "$PSScriptRoot\..\.env.production", [string]$Url = '')
$ErrorActionPreference = 'Stop'

if (-not (Test-Path $Fichier)) { throw "Fichier introuvable : $Fichier" }
if (-not $Url) {
  $secure = Read-Host "Collez l'adresse de connexion Neon (la saisie reste invisible), puis Entrée" -AsSecureString
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { $Url = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
}
$Url = $Url.Trim().Trim('"').Trim("'")

if ($Url -notmatch '^postgres(ql)?://') { throw "L'adresse doit commencer par postgresql:// (copiez-la depuis Neon : Connect > Connection string)." }
try { $u = [Uri]$Url } catch { throw "Adresse mal formée." }
if (-not $u.Host -or -not $u.UserInfo.Contains(':')) { throw "Il manque l'hôte ou le mot de passe dans l'adresse." }
if ($u.AbsolutePath.Length -lt 2) { throw "Il manque le nom de la base à la fin de l'adresse (…/poteaux)." }

# Paramètres : on garde ceux d'origine sauf sslmode (forcé) et channel_binding (retiré)
$autres = @()
if ($u.Query.Length -gt 1) { $autres = $u.Query.TrimStart('?').Split('&') | Where-Object { $_ -and $_ -notmatch '^(sslmode|channel_binding)=' } }
$base = $Url.Split('?')[0]
$etaitPooler = $u.Host -match '-pooler'
if ($etaitPooler) { $base = $base -replace '-pooler', '' }   # connexion DIRECTE : plus simple et plus rapide pour cette application
$final = $base + '?' + ((@('sslmode=verify-full') + $autres) -join '&')

$lignes = Get-Content $Fichier -Encoding UTF8
$trouve = $false
$nouvelles = foreach ($l in $lignes) { if ($l -match '^DATABASE_URL=') { $trouve = $true; "DATABASE_URL=$final" } else { $l } }
if (-not $trouve) { $nouvelles = @("DATABASE_URL=$final") + $lignes }
[IO.File]::WriteAllText((Resolve-Path $Fichier).Path, (($nouvelles -join "`r`n") + "`r`n"), (New-Object Text.UTF8Encoding($false)))

$utilisateur = $u.UserInfo.Split(':')[0]
"Adresse enregistrée dans $(Split-Path $Fichier -Leaf) :"
"  hôte        : $($u.Host)"
"  base        : $($u.AbsolutePath.TrimStart('/'))"
"  utilisateur : $utilisateur"
"  mot de passe: présent ($($u.UserInfo.Split(':',2)[1].Length) caractères, non affiché)"
"  options     : $((@('sslmode=verify-full') + $autres) -join ', ')"
if ($etaitPooler) { "NOTE : l'adresse collée passait par le « pooler » de Neon ; elle a été convertie en connexion DIRECTE (même base, même mot de passe)." }
if ($u.Host -notmatch 'neon\.tech$') { "ATTENTION : l'hôte ne se termine pas par neon.tech : vérifiez que c'est bien l'adresse Neon." }

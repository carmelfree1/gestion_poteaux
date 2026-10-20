# Prépare une base de TEST sur un serveur PostgreSQL local et met à jour DATABASE_URL_TEST dans .env (sans éditeur, saisie masquée).
#   powershell -ExecutionPolicy Bypass -File tools\preparer_base_test.ps1            (serveur PostgreSQL 18 sur le port 5433)
#   powershell -ExecutionPolicy Bypass -File tools\preparer_base_test.ps1 -Version 16 -Port 5432
# Fermez .env dans VS Code avant (sinon l'éditeur signalera que le fichier a changé).
param([int]$Version = 18, [int]$Port = 5433, [string]$Base = 'poteaux_test', [string]$Utilisateur = 'postgres',
      [string]$Fichier = "$PSScriptRoot\..\.env", [string]$MotDePasse = '')
$ErrorActionPreference = 'Stop'

if ($Base -notmatch 'test') { throw "Par sécurité, le nom de la base de test doit contenir « test » (les tests vident cette base)." }
$psql = Join-Path $env:ProgramFiles "PostgreSQL\$Version\bin\psql.exe"
if (-not (Test-Path $psql)) { throw "psql $Version introuvable : $psql" }
if (-not (Test-Path $Fichier)) { throw "Fichier introuvable : $Fichier" }

if (-not $MotDePasse) {
  $secure = Read-Host "Mot de passe de l'utilisateur '$Utilisateur' du serveur PostgreSQL $Version (port $Port) - saisie invisible" -AsSecureString
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { $MotDePasse = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
}
$env:PGPASSWORD = $MotDePasse
try {
  $v = & $psql -h localhost -p $Port -U $Utilisateur -d postgres -tA -c "SHOW server_version" 2>&1
  if ($LASTEXITCODE -ne 0) { throw "Connexion impossible (mot de passe, port ou service ?) : $v" }
  "Serveur : PostgreSQL $v (port $Port)"
  if (-not "$v".StartsWith("$Version")) { throw "Le serveur du port $Port est en version $v, pas en $Version : vérifiez le port." }

  $existe = & $psql -h localhost -p $Port -U $Utilisateur -d postgres -tA -c "SELECT 1 FROM pg_database WHERE datname='$Base'"
  if ("$existe".Trim() -eq '1') { "Base '$Base' : existe déjà (conservée ; les tests la videront à chaque lancement)." }
  else {
    & $psql -h localhost -p $Port -U $Utilisateur -d postgres -q -c "CREATE DATABASE `"$Base`" ENCODING 'UTF8' TEMPLATE template0"
    if ($LASTEXITCODE -ne 0) { throw "Création de la base '$Base' impossible." }
    "Base '$Base' : créée (UTF8)."
  }
  $enc = & $psql -h localhost -p $Port -U $Utilisateur -d $Base -tA -c "SHOW server_encoding"
  if ("$enc".Trim() -ne 'UTF8') { "ATTENTION : encodage $enc (UTF8 attendu)." }
} finally { Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue }

$url = "postgres://{0}:{1}@localhost:{2}/{3}" -f $Utilisateur, [Uri]::EscapeDataString($MotDePasse), $Port, $Base
$lignes = Get-Content $Fichier -Encoding UTF8
$trouve = $false
$nouvelles = foreach ($l in $lignes) { if ($l -match '^DATABASE_URL_TEST=') { $trouve = $true; "DATABASE_URL_TEST=$url" } else { $l } }
if (-not $trouve) { $nouvelles = @($lignes) + "DATABASE_URL_TEST=$url" }
[IO.File]::WriteAllText((Resolve-Path $Fichier).Path, (($nouvelles -join "`r`n") + "`r`n"), (New-Object Text.UTF8Encoding($false)))
"DATABASE_URL_TEST enregistrée dans $(Split-Path $Fichier -Leaf) : localhost:$Port/$Base (utilisateur $Utilisateur, mot de passe non affiché)."

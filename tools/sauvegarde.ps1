# Sauvegarde de la base de production avec pg_dump : un fichier .dump horodaté, les 14 dernières sont conservées.
#   powershell -ExecutionPolicy Bypass -File tools\sauvegarde.ps1
# Lit dans .env : BACKUP_DATABASE_URL (adresse EXTERNE de la base ; à défaut DATABASE_URL).
# Pour une base distante qui exige TLS, ajoutez  ?sslmode=require  à l'adresse.
#   Pour sauvegarder la base de PRODUCTION (Neon) : -FichierEnv .env.production  (ou BACKUP_DATABASE_URL dans .env)
param([string]$Dossier = "$PSScriptRoot\..\sauvegardes", [int]$Garder = 14, [string]$FichierEnv = '.env')
$ErrorActionPreference = 'Stop'

function Lire-Env($nom) {
  $f = Join-Path $PSScriptRoot "..\$FichierEnv"
  if (-not (Test-Path $f)) { return $null }
  $l = Get-Content $f -Encoding UTF8 | Where-Object { $_ -match "^\s*$nom\s*=" } | Select-Object -First 1
  if ($l) { return ($l -replace "^\s*$nom\s*=\s*", '').Trim().Trim('"') }
}
$url = Lire-Env 'BACKUP_DATABASE_URL'; if (-not $url) { $url = Lire-Env 'DATABASE_URL' }
if (-not $url) { throw "Ni BACKUP_DATABASE_URL ni DATABASE_URL dans .env" }
if ($url -match '^(memory:|pglite:)') { throw "La base est PGlite (embarquée) : copiez simplement le dossier data\pgdata, pg_dump ne s'applique pas." }

# pg_dump doit être AU MOINS aussi récent que le serveur (un pg_dump 16 refuse de sauvegarder un serveur 18) :
# on prend la version la plus récente installée (variable PGDUMP pour en imposer une).
$candidats = @()
if ($env:PGDUMP -and (Test-Path $env:PGDUMP)) { $candidats += [pscustomobject]@{ Chemin = $env:PGDUMP; Version = 999 } }
$racine = Join-Path $env:ProgramFiles 'PostgreSQL'
if (Test-Path $racine) {
  $candidats += Get-ChildItem $racine -Directory -ErrorAction SilentlyContinue | ForEach-Object {
    $exe = Join-Path $_.FullName 'bin\pg_dump.exe'
    $num = 0; if ((Test-Path $exe) -and [int]::TryParse($_.Name, [ref]$num)) { [pscustomobject]@{ Chemin = $exe; Version = $num } }
  }
}
$cmd = (Get-Command pg_dump -ErrorAction SilentlyContinue).Source
if ($cmd) { $v = (& $cmd --version) -replace '[^0-9.]', ' '; $candidats += [pscustomobject]@{ Chemin = $cmd; Version = [int](($v.Trim() -split '[ .]')[0]) } }
$choisi = $candidats | Sort-Object Version -Descending | Select-Object -First 1
if (-not $choisi) { throw "pg_dump introuvable : installez les outils clients PostgreSQL." }
$pgdump = $choisi.Chemin
"Outil utilisé : {0} (version {1})" -f $pgdump, (& $pgdump --version)

# sslmode=verify-full/verify-ca exige un fichier de certificats racines que Windows ne fournit pas à pg_dump :
# on le génère à partir des racines publiques intégrées à Node (les mêmes que celles utilisées par l'application).
$racines = $null
if ($url -match 'sslmode=verify-(full|ca)' -and $url -notmatch 'sslrootcert=') {
  $node = (Get-Command node -ErrorAction SilentlyContinue).Source
  if (-not $node) { throw "Node.js introuvable : il sert à fournir les certificats racines pour sslmode=verify-full." }
  $racines = Join-Path ([IO.Path]::GetTempPath()) ("racines-{0}.pem" -f [guid]::NewGuid().ToString('N'))
  & $node -e "require('fs').writeFileSync(process.argv[1], require('tls').rootCertificates.join('\n'))" $racines
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path $racines)) { throw "Impossible de générer le fichier de certificats racines." }
  $url += ($(if ($url.Contains('?')) { '&' } else { '?' }) + 'sslrootcert=' + [Uri]::EscapeDataString($racines))
}

New-Item -ItemType Directory -Force $Dossier | Out-Null
$fichier = Join-Path $Dossier ("poteaux-{0:yyyy-MM-dd_HHmm}.dump" -f (Get-Date))
try { & $pgdump --format=custom --no-owner --no-acl --file $fichier $url }
finally { if ($racines) { Remove-Item $racines -ErrorAction SilentlyContinue } }
if ($LASTEXITCODE -ne 0) { Remove-Item $fichier -ErrorAction SilentlyContinue; throw "pg_dump a échoué (code $LASTEXITCODE)" }
"Sauvegarde créée : {0} ({1:N0} Ko)" -f $fichier, ((Get-Item $fichier).Length / 1KB)

# Rotation : on garde les $Garder plus récentes
Get-ChildItem $Dossier -Filter 'poteaux-*.dump' | Sort-Object LastWriteTime -Descending | Select-Object -Skip $Garder | Remove-Item -Force
"Sauvegardes conservées : {0}" -f (Get-ChildItem $Dossier -Filter 'poteaux-*.dump').Count
